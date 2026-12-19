-- AgroSat comercial — Fase 5: funções do painel de licenças.
-- Todas checam no servidor se quem chama é administrador do AgroSat e ficam registradas na auditoria.

create or replace function public.exigir_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() then raise exception 'apenas o administrador do AgroSat'; end if;
end $$;

-- histórico legível em cada licença (além da auditoria completa)
alter table public.licenses add column if not exists history jsonb not null default '[]'::jsonb;

create or replace function public._lic_hist(lic uuid, acao text, detalhe text) returns void
language sql security definer set search_path = '' as $$
  update public.licenses
     set history = history || jsonb_build_array(jsonb_build_object(
           'quando', now(), 'acao', acao, 'detalhe', detalhe,
           'por', (select u.email from auth.users u where u.id = auth.uid())))
   where id = lic
$$;

-- ---------------------------------------------------------------- cliente novo criado pelo administrador
-- A organização fica esperando o cliente: quando ele criar a conta com este e-mail, entra como dono
-- dela (com a licença já emitida), sem abrir um período de teste novo.
create or replace function public.admin_criar_cliente(
  p_nome text, p_email text, p_tipo text, p_plano text, p_status text,
  p_meses integer, p_valor numeric default null, p_metodo text default null, p_obs text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare org uuid; lic uuid; plano uuid; venc timestamptz; mail text := lower(trim(p_email));
begin
  perform public.exigir_admin();
  if coalesce(trim(p_nome), '') = '' or mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'nome e e-mail válidos são obrigatórios'; end if;
  if p_status not in ('ativa','teste','pendente') then raise exception 'situação inicial inválida'; end if;
  select id into plano from public.plans where code = p_plano;
  if plano is null then raise exception 'plano inexistente'; end if;
  if exists (select 1 from public.organizations o where lower(o.email) = mail and o.deleted_at is null) then
    raise exception 'já existe cliente com este e-mail';
  end if;
  venc := case when p_meses is null or p_meses <= 0 then null else now() + make_interval(months => p_meses) end;
  insert into public.organizations (name, kind, email) values (trim(p_nome), coalesce(p_tipo, 'produtor'), mail) returning id into org;
  insert into public.licenses (organization_id, plan_id, customer_name, email, status, activated_at, expires_at, grace_days, notes)
  values (org, plano, trim(p_nome), mail, p_status, case when p_status = 'pendente' then null else now() end, venc,
          coalesce((select (value->>'dias')::int from public.app_settings where key = 'tolerancia_padrao'), 5), p_obs)
  returning id into lic;
  perform public._lic_hist(lic, 'criada', format('plano %s, situação %s, %s', p_plano, p_status,
          coalesce('vence em ' || to_char(venc at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'), 'sem vencimento')));
  -- se a pessoa já tem conta, entra como dono agora
  insert into public.organization_members (organization_id, user_id, role)
  select org, u.id, 'owner' from auth.users u where lower(u.email) = mail
    and not exists (select 1 from public.organization_members m where m.user_id = u.id and m.role = 'owner');
  if p_valor is not null and p_valor > 0 then
    insert into public.payments (organization_id, license_id, amount, method, status, paid_at, period_start, period_end, notes, created_by)
    values (org, lic, p_valor, p_metodo, 'confirmado', now(), now(), venc, 'pagamento inicial', auth.uid());
  end if;
  return org;
end $$;

-- o cliente que o administrador já cadastrou assume a organização ao criar a conta
create or replace function public.criar_organizacao(p_nome text, p_tipo text default 'produtor')
returns uuid
language plpgsql security definer set search_path = '' as $$
declare org uuid; dias integer; plano uuid; codigo text; u uuid := auth.uid(); mail text;
begin
  if u is null then raise exception 'faça login'; end if;
  if exists (select 1 from public.organization_members m where m.user_id = u and m.role = 'owner') then
    raise exception 'você já é dono de uma organização';
  end if;
  select email into mail from auth.users where id = u;

  select o.id into org from public.organizations o
   where lower(o.email) = lower(mail) and o.deleted_at is null
     and not exists (select 1 from public.organization_members m where m.organization_id = o.id and m.role = 'owner')
   order by o.created_at limit 1;
  if org is not null then
    insert into public.organization_members (organization_id, user_id, role) values (org, u, 'owner');
    return org;
  end if;

  select coalesce((value->>'dias')::int, 14), coalesce(value->>'plano', 'profissional')
    into dias, codigo from public.app_settings where key = 'periodo_teste';
  dias := coalesce(dias, 14); codigo := coalesce(codigo, 'profissional');
  select id into plano from public.plans where code = codigo;
  if plano is null then raise exception 'plano de teste não configurado'; end if;
  insert into public.organizations (name, kind, email) values (p_nome, coalesce(p_tipo, 'produtor'), mail) returning id into org;
  insert into public.organization_members (organization_id, user_id, role) values (org, u, 'owner');
  insert into public.licenses (organization_id, plan_id, customer_name, email, status, activated_at, expires_at, grace_days)
    values (org, plano, p_nome, coalesce(mail, ''), 'teste', now(), now() + make_interval(days => dias),
            coalesce((select (value->>'dias')::int from public.app_settings where key = 'tolerancia_padrao'), 5))
    returning id into plano;   -- reaproveita a variável para o id da licença
  perform public._lic_hist(plano, 'criada', format('cadastro pelo app: teste de %s dias', dias));
  return org;
end $$;

-- ---------------------------------------------------------------- ações sobre uma licença
-- renovar: soma os meses a partir do vencimento (ou de hoje, se já venceu) e registra o pagamento
create or replace function public.admin_renovar(p_lic uuid, p_meses integer, p_valor numeric default null,
  p_metodo text default null, p_obs text default null) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare l public.licenses; ini timestamptz; fim timestamptz;
begin
  perform public.exigir_admin();
  if p_meses is null or p_meses < 1 or p_meses > 60 then raise exception 'informe de 1 a 60 meses'; end if;
  select * into l from public.licenses where id = p_lic for update;
  if l.id is null then raise exception 'licença inexistente'; end if;
  ini := greatest(coalesce(l.expires_at, now()), now());
  fim := ini + make_interval(months => p_meses);
  update public.licenses set status = 'ativa', expires_at = fim, activated_at = coalesce(activated_at, now()) where id = p_lic;
  if p_valor is not null and p_valor > 0 then
    insert into public.payments (organization_id, license_id, amount, method, status, paid_at, period_start, period_end, notes, created_by)
    values (l.organization_id, p_lic, p_valor, p_metodo, 'confirmado', now(), ini, fim, p_obs, auth.uid());
  end if;
  perform public._lic_hist(p_lic, 'renovada', format('+%s mês(es), vence em %s%s%s', p_meses,
          to_char(fim at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'),
          coalesce(', R$ ' || to_char(p_valor, 'FM999G999G990D00'), ''), coalesce(' — ' || p_obs, '')));
  return fim;
end $$;

create or replace function public.admin_situacao(p_lic uuid, p_status text, p_obs text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare antes text;
begin
  perform public.exigir_admin();
  if p_status not in ('ativa','teste','pendente','suspensa','expirada','cancelada') then raise exception 'situação inválida'; end if;
  select status into antes from public.licenses where id = p_lic for update;
  if antes is null then raise exception 'licença inexistente'; end if;
  update public.licenses set status = p_status,
         activated_at = case when p_status = 'ativa' then coalesce(activated_at, now()) else activated_at end
   where id = p_lic;
  perform public._lic_hist(p_lic, p_status, format('%s → %s%s', antes, p_status, coalesce(' — ' || p_obs, '')));
end $$;

create or replace function public.admin_mudar_plano(p_lic uuid, p_plano text, p_obs text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare novo uuid; antes text;
begin
  perform public.exigir_admin();
  select id into novo from public.plans where code = p_plano;
  if novo is null then raise exception 'plano inexistente'; end if;
  select p.code into antes from public.licenses l join public.plans p on p.id = l.plan_id where l.id = p_lic for update of l;
  if antes is null then raise exception 'licença inexistente'; end if;
  update public.licenses set plan_id = novo where id = p_lic;
  perform public._lic_hist(p_lic, 'plano', format('%s → %s%s', antes, p_plano, coalesce(' — ' || p_obs, '')));
end $$;

-- limites próprios da licença (null = usa o do plano), tolerância e vencimento manual
create or replace function public.admin_ajustar(p_lic uuid, p_farms integer, p_users integer, p_analises integer,
  p_tolerancia integer, p_vence timestamptz, p_obs text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.exigir_admin();
  update public.licenses set limit_farms = p_farms, limit_users = p_users, limit_analyses_month = p_analises,
         grace_days = coalesce(p_tolerancia, grace_days), expires_at = p_vence, notes = coalesce(p_obs, notes)
   where id = p_lic;
  if not found then raise exception 'licença inexistente'; end if;
  perform public._lic_hist(p_lic, 'ajuste', format('propriedades %s, usuários %s, análises/mês %s, tolerância %s dias, vence %s',
          coalesce(p_farms::text, 'do plano'), coalesce(p_users::text, 'do plano'), coalesce(p_analises::text, 'do plano'),
          coalesce(p_tolerancia::text, '—'), coalesce(to_char(p_vence at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'), 'sem vencimento')));
end $$;

create or replace function public.admin_pagamento(p_lic uuid, p_valor numeric, p_metodo text, p_pago_em timestamptz default now(),
  p_obs text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare org uuid; pid uuid;
begin
  perform public.exigir_admin();
  if p_valor is null or p_valor <= 0 then raise exception 'valor inválido'; end if;
  select organization_id into org from public.licenses where id = p_lic;
  if org is null then raise exception 'licença inexistente'; end if;
  insert into public.payments (organization_id, license_id, amount, method, status, paid_at, notes, created_by)
  values (org, p_lic, p_valor, p_metodo, 'confirmado', coalesce(p_pago_em, now()), p_obs, auth.uid()) returning id into pid;
  perform public._lic_hist(p_lic, 'pagamento', format('R$ %s%s', to_char(p_valor, 'FM999G999G990D00'), coalesce(' — ' || p_metodo, '')));
  return pid;
end $$;

create or replace function public.admin_estornar(p_pag uuid, p_obs text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare lic uuid;
begin
  perform public.exigir_admin();
  update public.payments set status = 'estornado', notes = concat_ws(' — ', notes, 'estornado: ' || coalesce(p_obs, ''))
   where id = p_pag returning license_id into lic;
  if lic is not null then perform public._lic_hist(lic, 'estorno', coalesce(p_obs, 'pagamento estornado')); end if;
end $$;

-- ---------------------------------------------------------------- leitura para o painel
create or replace function public.admin_clientes()
returns table (organization_id uuid, cliente text, tipo text, email text, dono text, uf char(2), criado timestamptz,
               license_id uuid, plano text, plano_nome text, situacao text, situacao_gravada text, vence timestamptz,
               tolerancia integer, limite_fazendas integer, limite_usuarios integer, fazendas integer, usuarios integer,
               preco_mes numeric, preco_ano numeric, ultimo_pagamento timestamptz, total_pago numeric, notas text, historico jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.exigir_admin();
  return query
  select o.id, o.name, o.kind, o.email,
         (select u.email::text from public.organization_members m join auth.users u on u.id = m.user_id
           where m.organization_id = o.id and m.role = 'owner' limit 1),
         o.uf, o.created_at,
         l.id, p.code, p.name,
         case when l.status in ('ativa','teste') and l.expires_at is not null
                   and now() > l.expires_at + make_interval(days => l.grace_days) then 'expirada' else l.status end,
         l.status, l.expires_at, l.grace_days,
         coalesce(l.limit_farms, p.limit_farms), coalesce(l.limit_users, p.limit_users),
         (select count(*)::int from public.farms f where f.organization_id = o.id and f.deleted_at is null),
         (select count(*)::int from public.organization_members m where m.organization_id = o.id),
         p.price_month, p.price_year,
         (select max(pg.paid_at) from public.payments pg where pg.organization_id = o.id and pg.status = 'confirmado'),
         (select coalesce(sum(pg.amount), 0) from public.payments pg where pg.organization_id = o.id and pg.status = 'confirmado'),
         l.notes, l.history
  from public.organizations o
  left join lateral (select * from public.licenses x where x.organization_id = o.id
                      order by (x.status in ('ativa','teste')) desc, x.created_at desc limit 1) l on true
  left join public.plans p on p.id = l.plan_id
  where o.deleted_at is null
  order by o.created_at desc;
end $$;

revoke execute on function public.exigir_admin(), public._lic_hist(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.admin_criar_cliente(text, text, text, text, text, integer, numeric, text, text),
  public.admin_renovar(uuid, integer, numeric, text, text), public.admin_situacao(uuid, text, text),
  public.admin_mudar_plano(uuid, text, text), public.admin_ajustar(uuid, integer, integer, integer, integer, timestamptz, text),
  public.admin_pagamento(uuid, numeric, text, timestamptz, text), public.admin_estornar(uuid, text), public.admin_clientes()
  from public, anon;
grant execute on function public.admin_criar_cliente(text, text, text, text, text, integer, numeric, text, text),
  public.admin_renovar(uuid, integer, numeric, text, text), public.admin_situacao(uuid, text, text),
  public.admin_mudar_plano(uuid, text, text), public.admin_ajustar(uuid, integer, integer, integer, integer, timestamptz, text),
  public.admin_pagamento(uuid, numeric, text, timestamptz, text), public.admin_estornar(uuid, text), public.admin_clientes()
  to authenticated;
