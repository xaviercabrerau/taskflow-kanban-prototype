-- Importar un tablero de Trello inserta de golpe cientos de tareas con fecha,
-- muchas ya vencidas. Sin esto, cada una crearía un evento en el Google
-- Calendar conectado. Solo se omite el INSERT de tareas importadas (llevan
-- custom_fields.trello_card_id): si después alguien cambia la fecha, el evento
-- se crea o actualiza como siempre. El resto de la función queda igual.
create or replace function public.notify_task_due_date_changed()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  notify_secret text;
begin
  if TG_OP = 'INSERT' and NEW.custom_fields ? 'trello_card_id' then
    return NEW;
  end if;

  if TG_OP = 'UPDATE' and NEW.due_date is not distinct from OLD.due_date then
    return NEW;
  end if;

  select decrypted_secret into notify_secret from vault.decrypted_secrets where name = 'internal_notify_secret';
  if notify_secret is null then
    return NEW;
  end if;

  perform net.http_post(
    url := 'https://task.conto.ec/api/internal/sync-calendar-event',
    body := jsonb_build_object(
      'tenantId', NEW.tenant_id,
      'taskId', NEW.id,
      'taskTitle', NEW.title,
      'dueDate', NEW.due_date,
      'taskUrl', 'https://task.conto.ec/orgs/' || NEW.tenant_id || '/tasks/' || NEW.id
    ),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', notify_secret)
  );

  return NEW;
end;
$function$;
