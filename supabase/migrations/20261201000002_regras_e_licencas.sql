-- AgroSat comercial — funções, gatilhos e regras de licença (validadas no servidor)

-- ---------------------------------------------------------------- utilitários
create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create or replace function public.calc_area_ha() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.geom is not null then
    new.area_ha := round((extensions.st_area(new.geom::extensions.geography) / 10000.0)::numeric, 4);
  end if;
  return new;
end $$;

-- linhas filhas herdam a organização da fazenda: ninguém grava dado de uma fazenda em outra organização
create or replace function public.herdar_org_da_fazenda() returns trigger
language plpgsql security definer set search_path = '' as $$
declare org uuid;
begin
  select f.organization_id into org from public.farms f where f.id = new.farm_id;
  if org is null then raise exception 'fazenda inexistente'; end if;
  new.organization_id := org;
  if tg_table_name <> 'paddocks' and new.paddock_id is not null then
    perform 1 from public.paddocks p where p.id = new.paddock_id and p.farm_id = new.farm_id;
    if not found then raise exception 'piquete não pertence a esta fazenda'; end if;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- quem é quem
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_platform_admin from public.profiles p where p.id = auth.uid()), false)
$$;

create or replace function public.member_role(org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.organization_members m where m.organization_id = org and m.user_id = auth.uid()
$$;

create or replace function public.is_member(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organization_members m where m.organization_id = org and m.user_id = auth.uid())
$$;

create or replace function public.can_write(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.member_role(org) in ('owner','admin','tecnico'), false)
$$;

create or replace function public.can_manage(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.member_role(org) in ('owner','admin'), false)
$$;

-- perfil criado junto com o usuário do Auth
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ninguém se promove a administrador do AgroSat pelo app
create or replace function public.proteger_admin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.is_platform_admin is distinct from old.is_platform_admin and not public.is_platform_admin() then
    raise exception 'sem permissão para alterar administrador';
  end if;
  return new;
end $$;
create trigger profiles_proteger_admin before update on public.profiles
  for each row execute function public.proteger_admin();

-- ---------------------------------------------------------------- licença efetiva (fonte da verdade)
-- Situação considerada: uma licença "ativa" ou "teste" cujo vencimento + tolerância já passou vale como "expirada".
create or replace function public.license_effective(org uuid)
returns table (license_id uuid, plan_code text, plan_name text, status text, expires_at timestamptz,
               limit_farms integer, limit_users integer, limit_analyses_month integer, features jsonb)
language sql stable security definer set search_path = '' as $$
  select l.id, p.code, p.name,
         case when l.status in ('ativa','teste') and l.expires_at is not null
                   and now() > l.expires_at + make_interval(days => l.grace_days) then 'expirada'
              else l.status end,
         l.expires_at,
         coalesce(l.limit_farms, p.limit_farms),
         coalesce(l.limit_users, p.limit_users),
         coalesce(l.limit_analyses_month, p.limit_analyses_month),
         p.features
  from public.licenses l join public.plans p on p.id = l.plan_id
  where l.organization_id = org
  order by (l.status in ('ativa','teste')) desc, l.created_at desc
  limit 1
$$;

-- o app chama esta função para saber o que liberar na tela (quem decide é o servidor)
create or replace function public.minha_licenca(org uuid)
returns table (license_id uuid, plan_code text, plan_name text, status text, expires_at timestamptz,
               limit_farms integer, limit_users integer, limit_analyses_month integer, features jsonb,
               farms_used integer, users_used integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.is_member(org) or public.is_platform_admin()) then
    raise exception 'sem acesso a esta organização';
  end if;
  return query
    select e.*,
           (select count(*)::int from public.farms f where f.organization_id = org and f.deleted_at is null),
           (select count(*)::int from public.organization_members m where m.organization_id = org)
    from public.license_effective(org) e;
end $$;

create or replace function public.licenca_liberada(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select e.status in ('ativa','teste') from public.license_effective(org) e), false)
$$;

-- limite de propriedades do plano
create or replace function public.checar_limite_fazendas() returns trigger
language plpgsql security definer set search_path = '' as $$
declare lim integer; usadas integer;
begin
  if public.is_platform_admin() then return new; end if;
  if not public.licenca_liberada(new.organization_id) then
    raise exception 'licença inativa: renove para cadastrar propriedades' using errcode = 'P0001';
  end if;
  select e.limit_farms into lim from public.license_effective(new.organization_id) e;
  if lim is not null then
    select count(*) into usadas from public.farms f where f.organization_id = new.organization_id and f.deleted_at is null;
    if usadas >= lim then
      raise exception 'limite de % propriedade(s) do plano atingido', lim using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

-- limite de usuários do plano
create or replace function public.checar_limite_usuarios() returns trigger
language plpgsql security definer set search_path = '' as $$
declare lim integer; usados integer;
begin
  if public.is_platform_admin() then return new; end if;
  select e.limit_users into lim from public.license_effective(new.organization_id) e;
  if lim is not null then
    select count(*) into usados from public.organization_members m where m.organization_id = new.organization_id;
    if usados >= lim then
      raise exception 'limite de % usuário(s) do plano atingido', lim using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

-- escrita de dados de campo/monitoramento só com licença liberada (dados antigos continuam legíveis)
create or replace function public.exigir_licenca() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_platform_admin() then return new; end if;
  if not public.licenca_liberada(new.organization_id) then
    raise exception 'licença inativa: seus dados estão preservados, renove para continuar registrando' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- criação de organização com período de teste
create or replace function public.criar_organizacao(p_nome text, p_tipo text default 'produtor')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare org uuid; dias integer; plano uuid; codigo text; u uuid := auth.uid(); mail text;
begin
  if u is null then raise exception 'faça login'; end if;
  if exists (select 1 from public.organization_members m where m.user_id = u and m.role = 'owner') then
    raise exception 'você já é dono de uma organização';
  end if;
  select coalesce((value->>'dias')::int, 14), coalesce(value->>'plano', 'profissional')
    into dias, codigo from public.app_settings where key = 'periodo_teste';
  dias := coalesce(dias, 14); codigo := coalesce(codigo, 'profissional');
  select id into plano from public.plans where code = codigo;
  if plano is null then raise exception 'plano de teste não configurado'; end if;
  select email into mail from auth.users where id = u;

  insert into public.organizations (name, kind, email) values (p_nome, coalesce(p_tipo, 'produtor'), mail) returning id into org;
  insert into public.organization_members (organization_id, user_id, role) values (org, u, 'owner');
  insert into public.licenses (organization_id, plan_id, customer_name, email, status, activated_at, expires_at)
    values (org, plano, p_nome, coalesce(mail, ''), 'teste', now(), now() + make_interval(days => dias));
  return org;
end $$;

-- ---------------------------------------------------------------- auditoria
create or replace function public.auditar() returns trigger
language plpgsql security definer set search_path = '' as $$
declare org uuid; rid text;
begin
  begin org := coalesce((to_jsonb(new)->>'organization_id')::uuid, (to_jsonb(old)->>'organization_id')::uuid);
  exception when others then org := null; end;
  rid := coalesce(to_jsonb(new)->>'id', to_jsonb(old)->>'id');
  insert into public.audit_logs (organization_id, user_id, table_name, record_id, action, old_data, new_data)
  values (org, auth.uid(), tg_table_name, rid, tg_op,
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------- gatilhos
create trigger t_upd before update on public.plans for each row execute function public.set_updated_at();
create trigger t_upd before update on public.organizations for each row execute function public.set_updated_at();
create trigger t_upd before update on public.profiles for each row execute function public.set_updated_at();
create trigger t_upd before update on public.customers for each row execute function public.set_updated_at();
create trigger t_upd before update on public.farms for each row execute function public.set_updated_at();
create trigger t_upd before update on public.paddocks for each row execute function public.set_updated_at();
create trigger t_upd before update on public.licenses for each row execute function public.set_updated_at();
create trigger t_upd before update on public.subscriptions for each row execute function public.set_updated_at();
create trigger t_upd before update on public.pasture_assessments for each row execute function public.set_updated_at();
create trigger t_upd before update on public.field_records for each row execute function public.set_updated_at();

create trigger t_area before insert or update of geom on public.farms for each row execute function public.calc_area_ha();
create trigger t_area before insert or update of geom on public.paddocks for each row execute function public.calc_area_ha();

create trigger t_org before insert or update of farm_id on public.paddocks for each row execute function public.herdar_org_da_fazenda();
create trigger t_org before insert or update of farm_id, paddock_id on public.satellite_observations for each row execute function public.herdar_org_da_fazenda();
create trigger t_org before insert or update of farm_id, paddock_id on public.pasture_assessments for each row execute function public.herdar_org_da_fazenda();
create trigger t_org before insert or update of farm_id, paddock_id on public.field_records for each row execute function public.herdar_org_da_fazenda();

create trigger t_limite before insert on public.farms for each row execute function public.checar_limite_fazendas();
create trigger t_limite before insert on public.organization_members for each row execute function public.checar_limite_usuarios();
create trigger t_licenca before insert on public.paddocks for each row execute function public.exigir_licenca();
create trigger t_licenca before insert on public.pasture_assessments for each row execute function public.exigir_licenca();
create trigger t_licenca before insert on public.field_records for each row execute function public.exigir_licenca();
create trigger t_licenca before insert on public.satellite_observations for each row execute function public.exigir_licenca();
create trigger t_licenca before insert on public.reports for each row execute function public.exigir_licenca();

create trigger t_audit after insert or update or delete on public.licenses for each row execute function public.auditar();
create trigger t_audit after insert or update or delete on public.payments for each row execute function public.auditar();
create trigger t_audit after insert or update or delete on public.subscriptions for each row execute function public.auditar();
create trigger t_audit after insert or update or delete on public.plans for each row execute function public.auditar();
create trigger t_audit after insert or update or delete on public.organization_members for each row execute function public.auditar();
create trigger t_audit after insert or update or delete on public.organizations for each row execute function public.auditar();
create trigger t_audit after insert or update or delete on public.farms for each row execute function public.auditar();
create trigger t_audit after delete on public.pasture_assessments for each row execute function public.auditar();
create trigger t_audit after delete on public.field_records for each row execute function public.auditar();
