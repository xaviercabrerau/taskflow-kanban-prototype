-- API v1: consulta y actualización de tareas por external_ticket_id.
--
-- Cierra el "Punto 5 de la base común" pendiente en
-- docs/plans/2026-09-03-crm-integration-design.md: un integrador externo (el
-- agente de WhatsApp vía n8n) necesita encontrar la tarea de un caso del CRM
-- por su número y actualizarla, sin acceso directo a la base.
--
-- Mismo patrón que mcp_list_tasks / mcp_move_task: SECURITY DEFINER, token
-- personal (tfmcp_...) validado aquí dentro, scopes tasks:read / tasks:write,
-- flag mcp_tokens_enabled de la organización y has_permission_as() sobre el
-- board de la tarea para escribir. Todo queda acotado al tenant del token.

create or replace function public.mcp_find_tasks_by_external_id(
  p_token text,
  p_external_ticket_id text
)
returns table(
  id uuid,
  title text,
  priority text,
  board_name text,
  column_label text,
  due_date date,
  external_ticket_id text,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess record;
begin
  select * into sess from mcp_sessions
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and revoked_at is null
    and (expires_at is null or expires_at > now());
  if sess.id is null then
    raise exception 'token inválido, revocado o expirado';
  end if;
  if not ('tasks:read' = any(sess.token_scopes)) then
    raise exception 'el token no tiene el scope tasks:read';
  end if;
  if not coalesce((select mcp_tokens_enabled from organizations where organizations.id = sess.tenant_id), true) then
    raise exception 'la organización deshabilitó el acceso MCP';
  end if;
  if p_external_ticket_id is null or length(trim(p_external_ticket_id)) = 0 then
    raise exception 'external_ticket_id es requerido';
  end if;

  update mcp_sessions set last_used_at = now() where mcp_sessions.id = sess.id;

  -- El índice único es por (tenant_id, external_ticket_id), así que como
  -- mucho hay una fila; se devuelve como tabla para mantener la forma de
  -- mcp_list_tasks y para que "no existe" sea una lista vacía, no un error.
  return query
    select t.id, t.title, t.priority, b.name, c.label, t.due_date::date,
           t.external_ticket_id, t.updated_at
    from tasks t
    join boards b on b.id = t.board_id
    join board_columns c on c.id = t.column_id
    where t.tenant_id = sess.tenant_id
      and t.external_ticket_id = trim(p_external_ticket_id);
end;
$function$;

-- Actualiza solo los campos que llegan no nulos: null significa "sin cambio".
-- No permite vaciar un campo; para eso hace falta la interfaz.
create or replace function public.mcp_update_task(
  p_token text,
  p_task_id uuid,
  p_title text default null,
  p_description text default null,
  p_priority text default null,
  p_due_date date default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess record;
  v_task record;
  v_changed text[] := array[]::text[];
begin
  select * into sess from mcp_sessions
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and revoked_at is null
    and (expires_at is null or expires_at > now());
  if sess.id is null then
    raise exception 'token inválido, revocado o expirado';
  end if;
  if not ('tasks:write' = any(sess.token_scopes)) then
    raise exception 'el token no tiene el scope tasks:write';
  end if;
  if not coalesce((select mcp_tokens_enabled from organizations where id = sess.tenant_id), true) then
    raise exception 'la organización deshabilitó el acceso MCP';
  end if;

  select * into v_task from tasks where id = p_task_id and tenant_id = sess.tenant_id;
  if v_task.id is null then
    raise exception 'tarea no encontrada';
  end if;

  if not public.has_permission_as(v_task.board_id, 'task.update', sess.user_id) then
    raise exception 'el usuario del token no tiene permiso task.update en este board';
  end if;

  if p_title is not null then
    if length(trim(p_title)) = 0 then
      raise exception 'title no puede estar vacío';
    end if;
    if length(p_title) > 300 then
      raise exception 'title no puede superar 300 caracteres';
    end if;
    v_changed := array_append(v_changed, 'title');
  end if;
  if p_description is not null then
    if length(p_description) > 20000 then
      raise exception 'description no puede superar 20000 caracteres';
    end if;
    v_changed := array_append(v_changed, 'description');
  end if;
  if p_priority is not null then
    if p_priority not in ('low', 'medium', 'high', 'urgent') then
      raise exception 'priority debe ser low, medium, high o urgent';
    end if;
    v_changed := array_append(v_changed, 'priority');
  end if;
  if p_due_date is not null then
    v_changed := array_append(v_changed, 'due_date');
  end if;

  if cardinality(v_changed) = 0 then
    raise exception 'no se indicó ningún campo para actualizar';
  end if;

  update tasks set
    title = coalesce(trim(p_title), title),
    description = coalesce(p_description, description),
    priority = coalesce(p_priority, priority),
    due_date = coalesce(p_due_date::timestamptz, due_date)
  where id = p_task_id;

  update mcp_sessions set last_used_at = now() where id = sess.id;

  insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
  values (sess.tenant_id, sess.user_id, 'mcp_agent', 'task_updated_from_mcp', 'task', p_task_id,
          jsonb_build_object('session_id', sess.id, 'fields', to_jsonb(v_changed)));
end;
$function$;

-- Igual que el resto de RPCs mcp_*: solo se llaman con el token dentro; anon
-- y authenticated pueden ejecutarlas porque la autorización es el propio token.
revoke all on function public.mcp_find_tasks_by_external_id(text, text) from public;
revoke all on function public.mcp_update_task(text, uuid, text, text, text, date) from public;
grant execute on function public.mcp_find_tasks_by_external_id(text, text) to anon, authenticated;
grant execute on function public.mcp_update_task(text, uuid, text, text, text, date) to anon, authenticated;
