-- Dos ajustes encontrados en la revisión del 2026-12-10 (agente de WhatsApp).
--
-- 1. ingest_webhook_task() convertía la prioridad 'urgent' en 'medium' sin
--    avisar: solo aceptaba high/medium/low, aunque tasks.priority admite
--    'urgent'. El agente de WhatsApp usa 'urgent' para transferir a un humano,
--    así que esas tareas llegaban como medias. Ahora acepta 'urgent' y además
--    valida el largo del título (300, igual que mcp_create_task) y de la
--    descripción (20000, igual que mcp_update_task).
--
-- 2. Funciones SECURITY DEFINER que solo deben correr desde pg_cron, desde
--    triggers o desde otras funciones del propio esquema seguían ejecutables
--    por anon (sin sesión) vía /rest/v1/rpc. Ninguna se llama desde la app con
--    esos roles (revisado en src/). Se quita EXECUTE a anon y, donde tampoco
--    la usa un usuario con sesión, a authenticated. get_cron_health queda
--    como está: /api/health/cron la llama con la clave anon a propósito.
--    record_daily_metrics_snapshot sigue disponible para authenticated
--    (generateTodaySnapshot en metrics-repo.ts).

create or replace function public.ingest_webhook_task(
  p_token text,
  p_title text,
  p_description text default null,
  p_priority text default null,
  p_due_date timestamptz default null,
  p_external_ticket_id text default null
)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  hook record;
  existing_task_id uuid;
  new_task_id uuid;
  next_position numeric;
begin
  select * into hook from webhooks_inbound
    where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and is_active
    limit 1;
  if hook.id is null then
    raise exception 'webhook inválido o inactivo';
  end if;

  if p_priority is not null and p_priority not in ('urgent', 'high', 'medium', 'low') then
    p_priority := 'medium';
  end if;
  if p_title is not null and length(p_title) > 300 then
    raise exception 'title no puede superar 300 caracteres';
  end if;
  if p_description is not null and length(p_description) > 20000 then
    raise exception 'description no puede superar 20000 caracteres';
  end if;

  if p_external_ticket_id is not null then
    select id into existing_task_id
    from tasks
    where tenant_id = hook.tenant_id and external_ticket_id = p_external_ticket_id
    limit 1;
  end if;

  if existing_task_id is not null then
    update tasks
    set title = coalesce(p_title, title),
        description = coalesce(p_description, description),
        priority = coalesce(p_priority, priority),
        due_date = coalesce(p_due_date, due_date),
        synced_from_crm_at = now()
    where id = existing_task_id;

    insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
    values (hook.tenant_id, null, 'webhook_inbound', 'task_updated_from_webhook', 'task', existing_task_id,
            jsonb_build_object('webhook_id', hook.id, 'external_ticket_id', p_external_ticket_id));

    return existing_task_id;
  end if;

  if p_title is null or length(trim(p_title)) = 0 then
    raise exception 'title es requerido';
  end if;

  select coalesce(max(position), 0) + 1 into next_position
  from tasks where column_id = hook.column_id;

  insert into tasks (
    tenant_id, board_id, column_id, title, description, priority, due_date, position,
    external_ticket_id, synced_from_crm_at
  )
  values (
    hook.tenant_id, hook.board_id, hook.column_id, p_title, p_description, coalesce(p_priority, 'medium'), p_due_date, next_position,
    p_external_ticket_id, case when p_external_ticket_id is not null then now() else null end
  )
  on conflict (tenant_id, external_ticket_id) where external_ticket_id is not null
  do update set
    title = coalesce(excluded.title, tasks.title),
    description = coalesce(excluded.description, tasks.description),
    priority = coalesce(excluded.priority, tasks.priority),
    due_date = coalesce(excluded.due_date, tasks.due_date),
    synced_from_crm_at = now()
  returning id into new_task_id;

  insert into audit_log (tenant_id, actor_id, source, action, resource_type, resource_id, metadata)
  values (hook.tenant_id, null, 'webhook_inbound', 'task_created_from_webhook', 'task', new_task_id,
          jsonb_build_object('webhook_id', hook.id, 'external_ticket_id', p_external_ticket_id));

  return new_task_id;
end;
$function$;

-- Solo pg_cron / triggers / otras funciones del esquema.
revoke execute on function public.purge_expired_audit_logs() from public, anon, authenticated;
revoke execute on function public.resolve_crm_sync_responses() from public, anon, authenticated;
revoke execute on function public.record_sprint_burndown_snapshot(uuid) from public, anon, authenticated;
revoke execute on function public.notify_task_due_date_changed() from public, anon, authenticated;
revoke execute on function public.handle_user_email_update() from public, anon, authenticated;
revoke execute on function public.has_permission_as(uuid, text, uuid) from public, anon, authenticated;

-- La usa un miembro con sesión desde la app; anon no.
revoke execute on function public.record_daily_metrics_snapshot(uuid) from public, anon;
