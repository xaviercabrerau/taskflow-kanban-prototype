-- Crear tareas por API/MCP: tres huecos encontrados al integrar con el CRM.
--
-- 1. mcp_create_task() convertía 'urgent' en 'medium' sin avisar, aunque
--    POST /api/v1/tasks lo documenta y tasks.priority lo admite. Es el mismo
--    fallo que 20261210230000 corrigió en ingest_webhook_task().
-- 2. mcp_create_task() y mcp_add_comment() no miraban
--    organizations.mcp_tokens_enabled (20260903210000 perdió la comprobación
--    que 20260828180000 había restaurado): con el acceso por token
--    deshabilitado en la organización, seguían escribiendo.
--
-- 3. Sin p_board_name, mcp_create_task() fallaba siempre con «record "v_board"
--    is not assigned yet»: se leía v_board.id sin haber ejecutado ningún
--    select sobre él. Con boards%rowtype arranca en null, como se pretendía.
--
-- El resto de cada cuerpo es idéntico al de 20260903210000.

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
  v_board boards%rowtype;
  v_column record;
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
  if p_priority not in ('urgent', 'high', 'medium', 'low') then
    p_priority := 'medium';
  end if;

  if p_board_name is not null then
    select * into v_board from boards where tenant_id = sess.tenant_id and name = p_board_name limit 1;
  end if;
  if v_board.id is null then
    select * into v_board from boards where tenant_id = sess.tenant_id order by created_at asc limit 1;
  end if;
  if v_board.id is null then
    raise exception 'no se encontró un board para esta organización';
  end if;

  if not public.has_permission_as(v_board.id, 'task.create', sess.user_id) then
    raise exception 'el usuario del token no tiene permiso task.create en este board';
  end if;

  select * into v_column from board_columns where board_id = v_board.id order by order_index asc limit 1;
  if v_column.id is null then
    raise exception 'el board no tiene columnas';
  end if;

  select coalesce(max(position), 0) + 1 into v_next_position from tasks where column_id = v_column.id;

  insert into tasks (tenant_id, board_id, column_id, title, priority, due_date, position)
  values (sess.tenant_id, v_board.id, v_column.id, trim(p_title), p_priority, p_due_date, v_next_position)
  returning id into v_task_id;

  update mcp_sessions set last_used_at = now() where id = sess.id;

  insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
  values (sess.tenant_id, sess.user_id, 'mcp_agent', 'task_created_from_mcp', 'task', v_task_id,
          jsonb_build_object('session_id', sess.id, 'client', sess.client));

  return v_task_id;
end;
$function$;

create or replace function public.mcp_add_comment(
  p_token text,
  p_task_id uuid,
  p_body text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess record;
  v_task record;
  v_comment_id uuid;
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
  if p_body is null or length(trim(p_body)) = 0 then
    raise exception 'body es requerido';
  end if;
  if length(p_body) > 4000 then
    raise exception 'body no puede superar 4000 caracteres';
  end if;

  select * into v_task from tasks where id = p_task_id and tenant_id = sess.tenant_id;
  if v_task.id is null then
    raise exception 'tarea no encontrada';
  end if;

  if not public.has_permission_as(v_task.board_id, 'task.update', sess.user_id) then
    raise exception 'el usuario del token no tiene permiso task.update en este board';
  end if;

  insert into comments (task_id, author_id, body, source)
  values (p_task_id, sess.user_id, trim(p_body), 'mcp_agent')
  returning id into v_comment_id;

  update mcp_sessions set last_used_at = now() where id = sess.id;

  insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
  values (sess.tenant_id, sess.user_id, 'mcp_agent', 'comment_added_from_mcp', 'task', p_task_id,
          jsonb_build_object('session_id', sess.id));

  return v_comment_id;
end;
$function$;
