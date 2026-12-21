-- Atención humana para el agente de WhatsApp (n8n).
-- * Cada tarea creada por el agente guarda el teléfono de WhatsApp del cliente.
-- * Si esa tarea está en una columna con key 'atencion_humana', el agente se
--   calla en ese chat (mcp_whatsapp_status).
-- * Los comentarios que empiezan con "@cliente" en esas tareas se envían por
--   WhatsApp (mcp_whatsapp_outbox + mcp_whatsapp_mark).

alter table public.tasks add column if not exists whatsapp_phone text;
create index if not exists tasks_tenant_whatsapp_phone_idx
  on public.tasks (tenant_id, whatsapp_phone) where whatsapp_phone is not null;

alter table public.comments add column if not exists whatsapp_sent_at timestamptz;
alter table public.comments add column if not exists whatsapp_error text;

-- Sesión de token común a las tres funciones de abajo.
create or replace function public.mcp_whatsapp_session(p_token text, p_scope text)
returns public.mcp_sessions
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess public.mcp_sessions;
begin
  select * into sess from mcp_sessions
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and revoked_at is null
    and (expires_at is null or expires_at > now());
  if sess.id is null then
    raise exception 'token inválido, revocado o expirado';
  end if;
  if not (p_scope = any(sess.token_scopes)) then
    raise exception 'el token no tiene el scope %', p_scope;
  end if;
  if not coalesce((select mcp_tokens_enabled from organizations where id = sess.tenant_id), true) then
    raise exception 'la organización deshabilitó el acceso MCP';
  end if;
  update mcp_sessions set last_used_at = now() where id = sess.id;
  return sess;
end;
$function$;
revoke all on function public.mcp_whatsapp_session(text, text) from public, anon, authenticated;

create or replace function public.mcp_whatsapp_link(p_token text, p_task_id uuid, p_phone text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess public.mcp_sessions;
  v_task record;
begin
  sess := public.mcp_whatsapp_session(p_token, 'tasks:write');
  if p_phone is null or p_phone !~ '^[0-9]{8,15}$' then
    raise exception 'teléfono inválido';
  end if;
  select * into v_task from tasks where id = p_task_id and tenant_id = sess.tenant_id;
  if v_task.id is null then
    raise exception 'tarea no encontrada';
  end if;
  if not public.has_permission_as(v_task.board_id, 'task.update', sess.user_id) then
    raise exception 'el usuario del token no tiene permiso task.update en este board';
  end if;
  update tasks set whatsapp_phone = p_phone where id = p_task_id;
end;
$function$;

create or replace function public.mcp_whatsapp_status(p_token text, p_phone text)
returns table(task_id uuid, external_ticket_id text, column_key text, paused boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess public.mcp_sessions;
begin
  sess := public.mcp_whatsapp_session(p_token, 'tasks:read');
  if p_phone is null or p_phone !~ '^[0-9]{8,15}$' then
    raise exception 'teléfono inválido';
  end if;
  -- La tarea abierta más reciente de ese teléfono; si alguna está en
  -- atención humana, esa manda.
  return query
    select t.id, t.external_ticket_id, c.key, (c.key = 'atencion_humana')
    from tasks t
    join board_columns c on c.id = t.column_id
    where t.tenant_id = sess.tenant_id
      and t.whatsapp_phone = p_phone
      and not c.is_done_state
    order by (c.key = 'atencion_humana') desc, t.created_at desc
    limit 1;
end;
$function$;

create or replace function public.mcp_whatsapp_outbox(p_token text)
returns table(comment_id uuid, task_id uuid, external_ticket_id text, phone text, message text, created_at timestamptz)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess public.mcp_sessions;
begin
  sess := public.mcp_whatsapp_session(p_token, 'tasks:read');
  return query
    select cm.id, t.id, t.external_ticket_id, t.whatsapp_phone,
           btrim(regexp_replace(cm.body, '^\s*@cliente[:,]?\s*', '', 'i')),
           cm.created_at
    from comments cm
    join tasks t on t.id = cm.task_id
    where t.tenant_id = sess.tenant_id
      and t.whatsapp_phone is not null
      and cm.body ~* '^\s*@cliente'
      and cm.whatsapp_sent_at is null
      and cm.whatsapp_error is null
      and cm.created_at > now() - interval '7 days'
    order by cm.created_at
    limit 50;
end;
$function$;

create or replace function public.mcp_whatsapp_mark(p_token text, p_comment_id uuid, p_error text default null)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess public.mcp_sessions;
  v_found uuid;
begin
  sess := public.mcp_whatsapp_session(p_token, 'tasks:write');
  update comments cm
  set whatsapp_sent_at = case when p_error is null then now() else null end,
      whatsapp_error = left(p_error, 500)
  from tasks t
  where cm.id = p_comment_id and t.id = cm.task_id and t.tenant_id = sess.tenant_id
  returning cm.id into v_found;
  if v_found is null then
    raise exception 'comentario no encontrado';
  end if;
end;
$function$;

revoke all on function public.mcp_whatsapp_link(text, uuid, text) from public;
revoke all on function public.mcp_whatsapp_status(text, text) from public;
revoke all on function public.mcp_whatsapp_outbox(text) from public;
revoke all on function public.mcp_whatsapp_mark(text, uuid, text) from public;
grant execute on function public.mcp_whatsapp_link(text, uuid, text) to anon, authenticated, service_role;
grant execute on function public.mcp_whatsapp_status(text, text) to anon, authenticated, service_role;
grant execute on function public.mcp_whatsapp_outbox(text) to anon, authenticated, service_role;
grant execute on function public.mcp_whatsapp_mark(text, uuid, text) to anon, authenticated, service_role;
