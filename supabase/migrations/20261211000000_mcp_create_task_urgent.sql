-- mcp_create_task convertía la prioridad 'urgent' en 'medium' sin avisar,
-- aunque la herramienta create_task de /api/mcp la anuncia en su enum y
-- tasks.priority la admite. Es el mismo fallo que se corrigió en
-- ingest_webhook_task (20261210230000).
--
-- Además:
-- - Sin p_board_name fallaba siempre con "record v_board is not assigned yet":
--   en PL/pgSQL no se puede leer v_board.id antes de asignar el record. Ahora
--   se guarda el id en una variable uuid.
-- - Respeta organizations.mcp_tokens_enabled, que mcp_update_task ya
--   comprobaba: con el acceso MCP deshabilitado se podía seguir creando tareas.

create or replace function public.mcp_create_task(
  p_token text,
  p_title text,
  p_priority text default 'medium',
  p_due_date date default null,
  p_board_name text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess record;
  v_board_id uuid;
  v_column_id uuid;
  v_next_position numeric;
  v_task_id uuid;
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
  if p_title is null or length(trim(p_title)) = 0 then
    raise exception 'title es requerido';
  end if;
  if length(p_title) > 300 then
    raise exception 'title no puede superar 300 caracteres';
  end if;
  if p_priority is null or p_priority not in ('urgent', 'high', 'medium', 'low') then
    p_priority := 'medium';
  end if;

  if p_board_name is not null then
    select id into v_board_id from boards where tenant_id = sess.tenant_id and name = p_board_name limit 1;
  end if;
  if v_board_id is null then
    select id into v_board_id from boards where tenant_id = sess.tenant_id order by created_at asc limit 1;
  end if;
  if v_board_id is null then
    raise exception 'no se encontró un board para esta organización';
  end if;

  if not public.has_permission_as(v_board_id, 'task.create', sess.user_id) then
    raise exception 'el usuario del token no tiene permiso task.create en este board';
  end if;

  select id into v_column_id from board_columns where board_id = v_board_id order by order_index asc limit 1;
  if v_column_id is null then
    raise exception 'el board no tiene columnas';
  end if;

  select coalesce(max(position), 0) + 1 into v_next_position from tasks where column_id = v_column_id;

  insert into tasks (tenant_id, board_id, column_id, title, priority, due_date, position)
  values (sess.tenant_id, v_board_id, v_column_id, trim(p_title), p_priority, p_due_date, v_next_position)
  returning id into v_task_id;

  update mcp_sessions set last_used_at = now() where id = sess.id;

  insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
  values (sess.tenant_id, sess.user_id, 'mcp_agent', 'task_created_from_mcp', 'task', v_task_id,
          jsonb_build_object('session_id', sess.id, 'client', sess.client));

  return v_task_id;
end;
$function$;
