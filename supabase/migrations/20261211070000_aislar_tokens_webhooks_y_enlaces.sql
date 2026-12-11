-- Cierra escrituras directas que saltaban el aislamiento entre organizaciones.
--
-- Las filas de mcp_sessions, webhooks_inbound y public_share_links autorizan a
-- leer o escribir sin sesion, y las crean RPC que validan organizacion y
-- permisos. Pero los usuarios autenticados tambien podian escribirlas
-- directamente por la API REST, y las politicas no comprobaban todo. En
-- organizations, un admin podia cambiar columnas reservadas al propietario.

set local lock_timeout = '5s';

-- 1. La app solo crea y revoca tokens con create_mcp_session / revoke_mcp_session.
revoke insert, update, delete on public.mcp_sessions from anon, authenticated;

-- 2. Webhooks: se crean con create_inbound_webhook; la app solo activa y desactiva.
revoke insert, update on public.webhooks_inbound from anon, authenticated;
grant update (is_active) on public.webhooks_inbound to authenticated;

-- 3. Enlaces publicos: se crean con create_share_link; la app solo revoca.
revoke insert, update on public.public_share_links from anon, authenticated;
grant update (revoked_at) on public.public_share_links to authenticated;

-- 4. Organizaciones: se crean con create_organization. Directamente solo se
--    editan los ajustes del panel; owner_id, plan, slug, etc. quedan fuera.
revoke insert, update on public.organizations from anon, authenticated;
grant update (audit_retention_days, mfa_required, sso_enabled, sso_domain, mcp_tokens_enabled)
  on public.organizations to authenticated;

-- 5. El tablero (y la columna o tarea) tiene que ser de la organizacion de la
--    fila. Va en un trigger para cubrir tambien a las RPC SECURITY DEFINER:
--    create_inbound_webhook no lo comprobaba.
create or replace function public.exigir_tablero_de_la_organizacion()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  f jsonb := to_jsonb(new);
begin
  if not exists (select 1 from boards where id = new.board_id and tenant_id = new.tenant_id) then
    raise exception 'el tablero no pertenece a esta organización';
  end if;
  if f ->> 'column_id' is not null and not exists (
    select 1 from board_columns where id = (f ->> 'column_id')::uuid and board_id = new.board_id
  ) then
    raise exception 'la columna no pertenece a este tablero';
  end if;
  if f ->> 'task_id' is not null and not exists (
    select 1 from tasks where id = (f ->> 'task_id')::uuid and board_id = new.board_id
  ) then
    raise exception 'la tarea no pertenece a este tablero';
  end if;
  return new;
end;
$$;
revoke all on function public.exigir_tablero_de_la_organizacion() from public, anon, authenticated;

drop trigger if exists trg_tablero_de_la_organizacion on public.webhooks_inbound;
create trigger trg_tablero_de_la_organizacion
  before insert or update of tenant_id, board_id, column_id on public.webhooks_inbound
  for each row execute function public.exigir_tablero_de_la_organizacion();

drop trigger if exists trg_tablero_de_la_organizacion on public.public_share_links;
create trigger trg_tablero_de_la_organizacion
  before insert or update of tenant_id, board_id, task_id on public.public_share_links
  for each row execute function public.exigir_tablero_de_la_organizacion();

drop trigger if exists trg_tablero_de_la_organizacion on public.recurring_task_templates;
create trigger trg_tablero_de_la_organizacion
  before insert or update of tenant_id, board_id, column_id on public.recurring_task_templates
  for each row execute function public.exigir_tablero_de_la_organizacion();

-- 6. Quien sale de la organizacion pierde sus tokens de esa organizacion.
create or replace function public.revocar_tokens_del_exmiembro()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  update mcp_sessions set revoked_at = now()
  where user_id = old.user_id and tenant_id = old.organization_id and revoked_at is null;
  return old;
end;
$$;
revoke all on function public.revocar_tokens_del_exmiembro() from public, anon, authenticated;

drop trigger if exists trg_revocar_tokens_del_exmiembro on public.organization_members;
create trigger trg_revocar_tokens_del_exmiembro
  after delete on public.organization_members
  for each row execute function public.revocar_tokens_del_exmiembro();

update public.mcp_sessions s set revoked_at = now()
where s.revoked_at is null and not exists (
  select 1 from public.organization_members m
  where m.user_id = s.user_id and m.organization_id = s.tenant_id
);
