-- Adjuntos por la API v1 (POST /api/v1/tasks/[id]/attachments), para que el
-- agente de WhatsApp (n8n) guarde en la tarea el PDF o la foto que envía el
-- cliente. El archivo lo sube la ruta con service_role al bucket privado
-- 'task-attachments'; estas dos funciones validan el token ANTES de subir y
-- registran la fila DESPUÉS, con las mismas reglas que mcp_add_comment.

create or replace function public.mcp_attachment_prepare(p_token text, p_task_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess record;
  v_task record;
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

  -- La ruta arma la ruta del objeto con este tenant: {tenant_id}/{task_id}/...
  return sess.tenant_id;
end;
$function$;

create or replace function public.mcp_add_attachment(
  p_token text,
  p_task_id uuid,
  p_file_name text,
  p_storage_path text,
  p_size_bytes bigint,
  p_mime_type text
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  sess record;
  v_task record;
  v_id uuid;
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

  if p_file_name is null or length(trim(p_file_name)) = 0 or length(p_file_name) > 255 then
    raise exception 'nombre de archivo inválido';
  end if;
  -- Solo se registra un objeto que esté bajo la carpeta de esta tarea.
  if p_storage_path is null
     or p_storage_path not like (sess.tenant_id::text || '/' || p_task_id::text || '/%')
     or position('..' in p_storage_path) > 0 then
    raise exception 'ruta de archivo inválida';
  end if;

  insert into attachments (task_id, file_name, file_url, file_size_bytes, mime_type, uploaded_by, source)
  values (p_task_id, trim(p_file_name), p_storage_path, p_size_bytes, p_mime_type, sess.user_id, 'upload')
  returning id into v_id;

  update mcp_sessions set last_used_at = now() where id = sess.id;

  insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
  values (sess.tenant_id, sess.user_id, 'mcp_agent', 'attachment_added_from_mcp', 'task', p_task_id,
          jsonb_build_object('session_id', sess.id, 'attachment_id', v_id, 'mime_type', p_mime_type,
                             'size_bytes', p_size_bytes));

  return v_id;
end;
$function$;

-- Igual que las demás funciones mcp_*: las llama la API con la clave anon y el
-- token del usuario, que es lo que se valida adentro.
revoke all on function public.mcp_attachment_prepare(text, uuid) from public;
revoke all on function public.mcp_add_attachment(text, uuid, text, text, bigint, text) from public;
grant execute on function public.mcp_attachment_prepare(text, uuid) to anon, authenticated, service_role;
grant execute on function public.mcp_add_attachment(text, uuid, text, text, bigint, text) to anon, authenticated, service_role;
