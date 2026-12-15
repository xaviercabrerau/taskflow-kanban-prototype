-- Mantenimiento de las tareas programadas y permisos sobrantes.
--
-- 1. cron.job_run_details no se limpiaba nunca (108.000 filas el 11-12-2026,
--    unas 1.500 nuevas por dia). get_cron_health, que es publica a proposito
--    para el monitoreo, la recorria entera: ~780 ms por llamada, lo que la
--    volvia una forma barata de cargar la base. Ahora:
--      a) un trabajo diario borra el historial de mas de 7 dias;
--      b) get_cron_health solo mira los ultimos 2 dias (el umbral mas largo
--         que vigila es 26 horas, asi que el resultado no cambia).
--
-- 2. call_github_sync_merged llamaba a task.conto.ec cada 15 minutos aunque
--    no hubiera ninguna tarea enlazada a un PR abierto. Ahora sale antes.
--
-- 3. Cuatro funciones SECURITY DEFINER que exigen sesion por dentro seguian
--    ejecutables por anon (por el grant a PUBLIC o directo). No era explotable,
--    pero sobraba: se quita, como en 20261210230000. authenticated las conserva.

-- 1a. Limpieza diaria del historial de cron (03:20 UTC).
select cron.unschedule(jobid) from cron.job where jobname = 'purge-cron-job-run-details';
select cron.schedule(
  'purge-cron-job-run-details',
  '20 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$
);

-- Limpieza inicial, para no esperar a la primera corrida.
delete from cron.job_run_details where end_time < now() - interval '7 days';

-- 1b. get_cron_health acotada a los ultimos 2 dias.
create or replace function public.get_cron_health()
returns table(job_name text, expected_interval text, last_run_at timestamptz, last_status text, is_stale boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_now timestamptz := now();
begin
  return query
  with monitored_jobs (job_name, expected_interval, max_age) as (
    values
      ('taskflow_check_due_soon_tasks', 'hourly', interval '2 hours'),
      ('taskflow_execute_due_date_automations', 'hourly', interval '2 hours'),
      ('taskflow_execute_sla_automations', 'hourly', interval '2 hours'),
      ('taskflow_execute_recurring_tasks', 'hourly', interval '2 hours'),
      ('purge-expired-audit-logs', 'daily', interval '26 hours'),
      ('record-daily-metrics-snapshots', 'daily', interval '26 hours'),
      ('taskflow_resolve_crm_sync_responses', 'every_minute', interval '10 minutes'),
      ('record-sprint-burndown-snapshots', 'daily', interval '26 hours'),
      ('taskflow_github_sync_merged', 'every_15_minutes', interval '45 minutes')
  ),
  last_runs as (
    select
      j.jobname,
      max(d.end_time) as last_end_time,
      (array_agg(d.status order by d.end_time desc))[1] as last_status
    from cron.job_run_details d
    join cron.job j on j.jobid = d.jobid
    where j.jobname in (select mj.job_name from monitored_jobs mj)
      and d.start_time > v_now - interval '2 days'
    group by j.jobname
  )
  select
    mj.job_name,
    mj.expected_interval,
    lr.last_end_time,
    lr.last_status,
    (lr.last_end_time is null or lr.last_end_time < v_now - mj.max_age) as is_stale
  from monitored_jobs mj
  left join last_runs lr on lr.jobname = mj.job_name;
end;
$function$;

-- 2. GitHub sync: no llamar si no hay enlaces pendientes.
create or replace function public.call_github_sync_merged()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cron_secret text;
begin
  if not exists (select 1 from task_github_links where state is distinct from 'merged') then
    return;
  end if;

  select decrypted_secret into v_cron_secret
  from vault.decrypted_secrets
  where name = 'cron_secret';

  if v_cron_secret is null then
    raise warning 'cron_secret no existe en Vault: no se llama a github-sync-merged';
    return;
  end if;

  perform net.http_get(
    url := 'https://task.conto.ec/api/cron/github-sync-merged',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_cron_secret),
    timeout_milliseconds := 30000
  );
end;
$function$;

-- 3. Fuera anon (y PUBLIC) de funciones que exigen sesion.
revoke execute on function public.create_inbound_webhook(uuid, uuid, uuid) from public, anon;
revoke execute on function public.upsert_integration(uuid, text, jsonb, text, boolean) from public, anon;
revoke execute on function public.remove_integration(uuid) from public, anon;
revoke execute on function public.search_profile_by_email(text) from public, anon;
revoke execute on function public.increment_template_install_count(uuid) from public, anon;
grant execute on function public.create_inbound_webhook(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.upsert_integration(uuid, text, jsonb, text, boolean) to authenticated, service_role;
grant execute on function public.remove_integration(uuid) to authenticated, service_role;
grant execute on function public.search_profile_by_email(text) to authenticated, service_role;
grant execute on function public.increment_template_install_count(uuid) to authenticated, service_role;
