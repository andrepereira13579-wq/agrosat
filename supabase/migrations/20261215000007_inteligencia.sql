-- AgroSat Inteligência (etapa 2) — base compartilhada dos agentes especialistas.
-- Guarda: versão da geometria usada em cada análise, cada análise (execução do coordenador) e o resultado
-- de cada agente no formato padrão. Histórico não se apaga pela API (sem políticas de exclusão).
-- Regras no servidor: separação por organização (RLS), licença liberada e limite mensal de análises do plano.

-- ---------------------------------------------------------------- versões da geometria de cada fazenda
create table public.farm_geometrias (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  versao          integer not null,
  hash            text not null,                      -- SHA-256 do GeoJSON normalizado (6 casas)
  geom            extensions.geometry(MultiPolygon, 4326) not null,
  area_ha         numeric(14,4),
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  unique (farm_id, versao),
  unique (farm_id, hash)
);
create index on public.farm_geometrias(farm_id);

-- ---------------------------------------------------------------- análises (uma execução do coordenador)
create table public.analises (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  geometria_id    uuid not null references public.farm_geometrias(id) on delete restrict,
  origem          text not null default 'manual' check (origem in ('manual','cadastro','reexecucao','agente')),
  agentes         text[] not null default '{}',
  situacao        text not null default 'em_processamento'
                  check (situacao in ('em_processamento','concluida','concluida_com_ressalvas','falhou')),
  resumo          jsonb not null default '{}'::jsonb,
  versao_app      text,
  iniciada_em     timestamptz not null default now(),
  concluida_em    timestamptz,
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now()
);
create index on public.analises(organization_id, created_at);
create index on public.analises(farm_id, created_at desc);

-- ---------------------------------------------------------------- resultado de cada agente (formato padrão)
create table public.resultados_agentes (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  analise_id      uuid not null references public.analises(id) on delete cascade,
  agente          text not null check (agente ~ '^[a-z0-9_]{2,30}$'),
  especialidade   text,
  objetivo        text,
  situacao        text not null check (situacao in ('aguardando','em_processamento','concluido','concluido_com_ressalvas',
                                                     'sem_dados','fonte_indisponivel','falha','necessita_revisao')),
  fontes          jsonb not null default '[]'::jsonb,  -- [{nome, url, referencia, reserva}]
  consultado_em   timestamptz not null default now(),
  dados           jsonb not null default '{}'::jsonb,
  calculos        jsonb not null default '[]'::jsonb,  -- [{descricao, valor, unidade, metodo}]
  interpretacao   text,
  evidencias      jsonb not null default '{}'::jsonb,  -- camadas (GeoJSON simplificado) mostradas no mapa
  confianca       text check (confianca in ('alta','media','baixa','nao_se_aplica')),
  limitacoes      jsonb not null default '[]'::jsonb,
  recomendacoes   jsonb not null default '[]'::jsonb,
  duracao_ms      integer,
  created_by      uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  check (octet_length(evidencias::text) < 2000000)
);
create index on public.resultados_agentes(analise_id);
create index on public.resultados_agentes(farm_id, agente, created_at desc);

-- ---------------------------------------------------------------- gatilhos
-- organização e fazenda sempre vêm do registro pai: ninguém grava resultado numa fazenda de outro cliente
create or replace function public.intel_herdar_org() returns trigger
language plpgsql security definer set search_path = '' as $$
declare org uuid; fz uuid;
begin
  if tg_table_name = 'resultados_agentes' then
    select a.organization_id, a.farm_id into org, fz from public.analises a where a.id = new.analise_id;
    if org is null then raise exception 'análise inexistente'; end if;
    new.farm_id := fz;
  else
    select f.organization_id into org from public.farms f where f.id = new.farm_id and f.deleted_at is null;
    if org is null then raise exception 'fazenda inexistente'; end if;
  end if;
  if tg_table_name = 'analises' then
    perform 1 from public.farm_geometrias g where g.id = new.geometria_id and g.farm_id = new.farm_id;
    if not found then raise exception 'geometria não pertence a esta fazenda'; end if;
  end if;
  new.organization_id := org;
  return new;
end $$;

-- limite mensal de análises do plano (licença validada no servidor)
create or replace function public.intel_limite_analises() returns trigger
language plpgsql security definer set search_path = '' as $$
declare lim integer; usadas integer;
begin
  if public.is_platform_admin() then return new; end if;
  if not public.licenca_liberada(new.organization_id) then
    raise exception 'licença inativa: seus dados estão preservados, renove para fazer novas análises' using errcode = 'P0001';
  end if;
  select e.limit_analyses_month into lim from public.license_effective(new.organization_id) e;
  if lim is not null then
    select count(*) into usadas from public.analises a
     where a.organization_id = new.organization_id and a.created_at >= date_trunc('month', now());
    if usadas >= lim then
      raise exception 'limite de % análise(s) por mês do plano atingido', lim using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

-- análise: depois de criada, só muda situação, resumo e conclusão (o resto é histórico)
create or replace function public.intel_proteger_analise() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.farm_id <> old.farm_id or new.geometria_id <> old.geometria_id or new.organization_id <> old.organization_id
     or new.iniciada_em <> old.iniciada_em or new.created_by is distinct from old.created_by or new.origem <> old.origem then
    raise exception 'campos históricos da análise não podem ser alterados';
  end if;
  return new;
end $$;

create trigger t_org before insert on public.farm_geometrias for each row execute function public.intel_herdar_org();
create trigger t_org before insert on public.analises for each row execute function public.intel_herdar_org();
create trigger t_org before insert on public.resultados_agentes for each row execute function public.intel_herdar_org();
create trigger t_licenca before insert on public.farm_geometrias for each row execute function public.exigir_licenca();
create trigger t_limite before insert on public.analises for each row execute function public.intel_limite_analises();
create trigger t_licenca before insert on public.resultados_agentes for each row execute function public.exigir_licenca();
create trigger t_area before insert on public.farm_geometrias for each row execute function public.calc_area_ha();
create trigger t_proteger before update on public.analises for each row execute function public.intel_proteger_analise();

revoke execute on function public.intel_herdar_org()       from public, anon, authenticated;
revoke execute on function public.intel_limite_analises()  from public, anon, authenticated;
revoke execute on function public.intel_proteger_analise() from public, anon, authenticated;

-- ---------------------------------------------------------------- regras de acesso
alter table public.farm_geometrias    enable row level security;
alter table public.analises           enable row level security;
alter table public.resultados_agentes enable row level security;

create policy fg_ler on public.farm_geometrias for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy fg_ins on public.farm_geometrias for insert to authenticated with check (public.can_write(organization_id));
create policy an_ler on public.analises for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy an_ins on public.analises for insert to authenticated with check (public.can_write(organization_id) and created_by = auth.uid());
create policy an_upd on public.analises for update to authenticated using (public.can_write(organization_id)) with check (public.can_write(organization_id));
create policy ra_ler on public.resultados_agentes for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy ra_ins on public.resultados_agentes for insert to authenticated with check (public.can_write(organization_id) and created_by = auth.uid());

-- ---------------------------------------------------------------- sincronizar fazenda do aparelho com o banco
-- Cria a fazenda (ou atualiza nome/UF/CAR/geometria) e devolve a versão da geometria usada.
-- Roda com os direitos de quem chama (RLS, limite de fazendas e licença continuam valendo).
create or replace function public.sincronizar_fazenda(p_org uuid, p_client_uuid uuid, p_nome text, p_uf text,
                                                      p_car text, p_geojson jsonb, p_hash text)
returns table (farm_id uuid, geometria_id uuid, versao integer, area_ha numeric)
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare g extensions.geometry; fz uuid; gid uuid; v integer; a numeric;
begin
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'código da geometria inválido'; end if;
  g := extensions.st_setsrid(extensions.st_geomfromgeojson(p_geojson::text), 4326);
  if not extensions.st_isvalid(g) then g := extensions.st_makevalid(g); end if;
  g := extensions.st_multi(extensions.st_collectionextract(g, 3));
  if extensions.st_isempty(g) or extensions.st_area(g::extensions.geography) < 100 then
    raise exception 'perímetro inválido ou com menos de 0,01 ha';
  end if;
  if extensions.st_xmin(g) < -75 or extensions.st_xmax(g) > -28 or extensions.st_ymin(g) < -35 or extensions.st_ymax(g) > 6 then
    raise exception 'perímetro fora do Brasil';
  end if;

  select f.id into fz from public.farms f where f.client_uuid = p_client_uuid and f.organization_id = p_org and f.deleted_at is null;
  if fz is null then
    insert into public.farms (organization_id, name, uf, car_code, geom, client_uuid, created_by)
    values (p_org, left(coalesce(nullif(trim(p_nome), ''), 'Fazenda'), 120), upper(nullif(p_uf, '')), nullif(p_car, ''), g, p_client_uuid, auth.uid())
    returning id into fz;
  else
    update public.farms f set name = left(coalesce(nullif(trim(p_nome), ''), f.name), 120), uf = coalesce(upper(nullif(p_uf, '')), f.uf),
      car_code = coalesce(nullif(p_car, ''), f.car_code), geom = g
     where f.id = fz
       and ((f.name, coalesce(f.uf, ''), coalesce(f.car_code, '')) is distinct from
            (left(coalesce(nullif(trim(p_nome), ''), f.name), 120), coalesce(upper(nullif(p_uf, '')), f.uf, ''), coalesce(nullif(p_car, ''), f.car_code, ''))
            or f.geom is null or not extensions.st_equals(f.geom, g));
  end if;

  select fg.id, fg.versao, fg.area_ha into gid, v, a from public.farm_geometrias fg where fg.farm_id = fz and fg.hash = p_hash;
  if gid is null then
    select coalesce(max(fg.versao), 0) + 1 into v from public.farm_geometrias fg where fg.farm_id = fz;
    insert into public.farm_geometrias (organization_id, farm_id, versao, hash, geom)
    values (p_org, fz, v, p_hash, g) returning id, farm_geometrias.area_ha into gid, a;
  end if;
  return query select fz, gid, v, a;
end $$;
revoke execute on function public.sincronizar_fazenda(uuid, uuid, text, text, text, jsonb, text) from public, anon;
grant execute on function public.sincronizar_fazenda(uuid, uuid, text, text, text, jsonb, text) to authenticated;
