-- AgroSat comercial — estrutura do banco (Fase 3)
-- Multiempresa: todo dado de cliente pertence a uma organização (organization_id).
-- Identificadores UUID; geometrias em PostGIS (SIRGAS/WGS84 lon-lat, EPSG:4326).

create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- planos
create table public.plans (
  id            uuid primary key default gen_random_uuid(),
  code          text not null unique,                 -- basico | profissional | empresarial | ...
  name          text not null,
  description   text,
  price_month   numeric(12,2),                        -- null = ainda não definido (configurável no painel)
  price_year    numeric(12,2),
  limit_farms   integer,                              -- null = sem limite
  limit_users   integer,
  limit_analyses_month integer,
  features      jsonb not null default '{}'::jsonb,   -- {"ndre":true,"lotacao":true,...}
  active        boolean not null default true,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- configurações comerciais gerais (período de teste, tolerância etc.)
create table public.app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- organizações e pessoas
create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  kind        text not null default 'produtor' check (kind in ('produtor','consultoria','empresa','cooperativa')),
  document    text,                                   -- CPF/CNPJ (dado pessoal: LGPD)
  email       text,
  phone       text,
  municipality text,
  uf          char(2),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text,
  phone       text,
  professional_registry text,                         -- CRMV / CREA / registro do responsável técnico
  is_platform_admin boolean not null default false,   -- administrador do AgroSat (só pelo banco)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id         uuid not null references public.profiles(id) on delete cascade,
  role            text not null default 'tecnico' check (role in ('owner','admin','tecnico','leitor')),
  created_at      timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index on public.organization_members(user_id);

-- clientes (produtores) atendidos por uma consultoria/empresa
create table public.customers (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name            text not null,
  document        text,
  email           text,
  phone           text,
  municipality    text,
  uf              char(2),
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index on public.customers(organization_id);

-- ---------------------------------------------------------------- propriedades e piquetes
create table public.farms (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  customer_id     uuid references public.customers(id) on delete set null,
  name            text not null,
  car_code        text,
  uf              char(2),
  municipality    text,
  geom            extensions.geometry(MultiPolygon, 4326),
  area_ha         numeric(14,4),                      -- calculada pela geometria (gatilho)
  settings        jsonb not null default '{}'::jsonb, -- parâmetros de lotação etc.
  client_uuid     uuid unique,                        -- id criado no aparelho (sincronização offline)
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index on public.farms(organization_id);
create index on public.farms(customer_id);
create index farms_geom_gix on public.farms using gist (geom);

create table public.paddocks (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  name            text not null,
  geom            extensions.geometry(MultiPolygon, 4326),
  area_ha         numeric(14,4),
  forage_species  text,                               -- espécie/cultivar forrageira
  grazing_system  text check (grazing_system in ('continuo','rotacionado','alternado','diferido')),
  fertilization   text,
  notes           text,
  client_uuid     uuid unique,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index on public.paddocks(farm_id);
create index on public.paddocks(organization_id);
create index paddocks_geom_gix on public.paddocks using gist (geom);

-- ---------------------------------------------------------------- licenças, assinaturas e pagamentos
create table public.licenses (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id         uuid not null references public.plans(id),
  customer_name   text not null,
  email           text not null,
  status          text not null default 'teste'
                  check (status in ('ativa','teste','pendente','suspensa','expirada','cancelada')),
  activated_at    timestamptz,
  expires_at      timestamptz,
  grace_days      integer not null default 0,         -- tolerância após o vencimento
  -- limites: null = usa o do plano
  limit_farms     integer,
  limit_users     integer,
  limit_analyses_month integer,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index on public.licenses(organization_id);
create index on public.licenses(status, expires_at);

create table public.subscriptions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  license_id      uuid references public.licenses(id) on delete set null,
  plan_id         uuid not null references public.plans(id),
  billing_cycle   text not null default 'mensal' check (billing_cycle in ('mensal','anual')),
  status          text not null default 'ativa' check (status in ('ativa','pendente','cancelada','encerrada')),
  auto_renew      boolean not null default false,
  current_period_start timestamptz,
  current_period_end   timestamptz,
  provider        text,                               -- plataforma de pagamento (manual por enquanto)
  external_ref    text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index on public.subscriptions(organization_id);

create table public.payments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  license_id      uuid references public.licenses(id) on delete set null,
  subscription_id uuid references public.subscriptions(id) on delete set null,
  amount          numeric(12,2) not null,
  currency        char(3) not null default 'BRL',
  status          text not null default 'confirmado' check (status in ('pendente','confirmado','estornado','cancelado')),
  method          text,                               -- pix, boleto, cartão, plataforma...
  provider        text,
  external_ref    text,
  paid_at         timestamptz,
  period_start    timestamptz,
  period_end      timestamptz,
  notes           text,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index on public.payments(organization_id);
create index on public.payments(paid_at);

create table public.usage_records (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id         uuid references public.profiles(id) on delete set null,
  farm_id         uuid references public.farms(id) on delete set null,
  kind            text not null,                      -- analise_ndvi | relatorio_completo | situacao | ...
  quantity        integer not null default 1,
  created_at      timestamptz not null default now()
);
create index on public.usage_records(organization_id, created_at);

-- ---------------------------------------------------------------- monitoramento e campo
create table public.satellite_observations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  paddock_id      uuid references public.paddocks(id) on delete cascade,
  sensor          text not null,                      -- sentinel-2 | landsat | cbers-4a
  scene_id        text not null,
  scene_date      date not null,
  cloud_pct       numeric(5,2),
  ndvi_mean       numeric(6,4),
  ndvi_p10        numeric(6,4),
  ndvi_p90        numeric(6,4),
  ndre_mean       numeric(6,4),
  stats           jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);
create unique index satobs_unica on public.satellite_observations
  (farm_id, coalesce(paddock_id, '00000000-0000-0000-0000-000000000000'::uuid), sensor, scene_id);
create index on public.satellite_observations(farm_id, scene_date);
create index on public.satellite_observations(organization_id);

-- avaliação de pastagem MEDIDA em campo (separada do que é estimado por satélite/modelo)
create table public.pasture_assessments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  paddock_id      uuid references public.paddocks(id) on delete cascade,
  assessed_at     date not null,
  height_cm       numeric(6,1),
  forage_mass_kg_ms_ha numeric(8,1),
  bare_soil_pct   numeric(5,1) check (bare_soil_pct between 0 and 100),
  weeds_pct       numeric(5,1) check (weeds_pct between 0 and 100),
  forage_species  text,
  condition       text check (condition in ('boa','regular','degradada','em_recuperacao')),  -- diagnóstico de campo
  method          text,                               -- régua, quadrado, disco, visual
  notes           text,
  photo_paths     text[] not null default '{}',
  client_uuid     uuid unique,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index on public.pasture_assessments(farm_id, assessed_at);
create index on public.pasture_assessments(organization_id);

create table public.field_records (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid not null references public.farms(id) on delete cascade,
  paddock_id      uuid references public.paddocks(id) on delete set null,
  kind            text not null,                      -- observacao | foto | ocorrencia | manejo
  recorded_at     timestamptz not null default now(),
  location        extensions.geography(Point, 4326),
  data            jsonb not null default '{}'::jsonb,
  photo_paths     text[] not null default '{}',
  notes           text,
  client_uuid     uuid unique,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index on public.field_records(farm_id, recorded_at);
create index on public.field_records(organization_id);

create table public.reports (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  farm_id         uuid references public.farms(id) on delete set null,
  kind            text not null,                      -- completo | resumo | piquetes | lotacao
  title           text not null,
  storage_path    text,                               -- PDF/Excel no Storage
  params          jsonb not null default '{}'::jsonb,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index on public.reports(organization_id, created_at);

create table public.audit_logs (
  id              bigint generated always as identity primary key,
  organization_id uuid,
  user_id         uuid,
  table_name      text not null,
  record_id       text,
  action          text not null,                      -- INSERT | UPDATE | DELETE | ação de negócio
  old_data        jsonb,
  new_data        jsonb,
  created_at      timestamptz not null default now()
);
create index on public.audit_logs(organization_id, created_at);
create index on public.audit_logs(table_name, record_id);
