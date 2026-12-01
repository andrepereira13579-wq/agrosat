-- AgroSat — teste de isolamento entre clientes e de limites de licença.
-- Rodar no SQL Editor do projeto DEPOIS das migrations. Tudo acontece dentro de uma transação
-- e é desfeito no final (rollback): não deixa dado de teste no banco.
begin;

-- dois usuários de teste no Auth
insert into auth.users (id, email, raw_user_meta_data, aud, role)
values ('11111111-1111-1111-1111-111111111111', 'teste.a@agrosat.invalid', '{"full_name":"Teste A"}', 'authenticated', 'authenticated'),
       ('22222222-2222-2222-2222-222222222222', 'teste.b@agrosat.invalid', '{"full_name":"Teste B"}', 'authenticated', 'authenticated');

create temp table resultado (teste text, ok boolean, detalhe text);
grant all on resultado to authenticated;

-- ===== usuário A cria a organização e uma fazenda
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select set_config('agrosat.org_a', public.criar_organizacao('Fazendas do A', 'produtor')::text, true);
insert into public.farms (organization_id, name, geom)
values (current_setting('agrosat.org_a')::uuid, 'Fazenda A',
        extensions.st_multi(extensions.st_geomfromtext('POLYGON((-45.80 -3.94,-45.78 -3.94,-45.78 -3.92,-45.80 -3.92,-45.80 -3.94))', 4326)));
insert into resultado select 'A vê a própria fazenda', count(*) = 1, count(*)::text from public.farms;
insert into resultado select 'área calculada pela geometria (≈ 490 ha)', area_ha between 400 and 600, area_ha::text from public.farms limit 1;
insert into resultado select 'A recebeu licença de teste', status = 'teste', status from public.minha_licenca(current_setting('agrosat.org_a')::uuid);

-- A tenta se promover a administrador do AgroSat
do $$ begin
  update public.profiles set is_platform_admin = true where id = auth.uid();
  insert into resultado values ('A NÃO consegue virar admin', false, 'conseguiu');
exception when others then insert into resultado values ('A NÃO consegue virar admin', true, sqlerrm); end $$;

-- A tenta mudar a própria licença para "ativa"
update public.licenses set status = 'ativa', expires_at = now() + interval '10 years';
insert into resultado select 'A NÃO altera a própria licença', status = 'teste', status from public.licenses;

-- ===== usuário B: não pode ver nada de A
select set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
insert into resultado select 'B não vê a fazenda de A', count(*) = 0, count(*)::text from public.farms;
insert into resultado select 'B não vê a organização de A', count(*) = 0, count(*)::text from public.organizations;
insert into resultado select 'B não vê a licença de A', count(*) = 0, count(*)::text from public.licenses;
do $$ begin
  insert into public.farms (organization_id, name) values (current_setting('agrosat.org_a')::uuid, 'Invasão');
  insert into resultado values ('B NÃO grava na organização de A', false, 'gravou');
exception when others then insert into resultado values ('B NÃO grava na organização de A', true, sqlerrm); end $$;
do $$ begin
  perform * from public.minha_licenca(current_setting('agrosat.org_a')::uuid);
  insert into resultado values ('B NÃO consulta a licença de A', false, 'consultou');
exception when others then insert into resultado values ('B NÃO consulta a licença de A', true, sqlerrm); end $$;

-- ===== limite do plano: A no plano Básico (2 propriedades)
reset role;
update public.licenses set plan_id = (select id from public.plans where code = 'basico'), status = 'ativa'
 where organization_id = current_setting('agrosat.org_a')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
insert into public.farms (organization_id, name) values (current_setting('agrosat.org_a')::uuid, 'Fazenda A2');
do $$ begin
  insert into public.farms (organization_id, name) values (current_setting('agrosat.org_a')::uuid, 'Fazenda A3');
  insert into resultado values ('Básico bloqueia a 3ª propriedade', false, 'cadastrou');
exception when others then insert into resultado values ('Básico bloqueia a 3ª propriedade', true, sqlerrm); end $$;

-- ===== licença vencida: dados continuam visíveis, novos registros bloqueados
reset role;
update public.licenses set expires_at = now() - interval '30 days', grace_days = 5
 where organization_id = current_setting('agrosat.org_a')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
insert into resultado select 'vencida aparece como expirada', status = 'expirada', status from public.minha_licenca(current_setting('agrosat.org_a')::uuid);
insert into resultado select 'vencida: dados preservados', count(*) = 2, count(*)::text from public.farms;
do $$ begin
  insert into public.pasture_assessments (farm_id, assessed_at, height_cm)
  select id, current_date, 30 from public.farms limit 1;
  insert into resultado values ('vencida bloqueia avaliação nova', false, 'gravou');
exception when others then insert into resultado values ('vencida bloqueia avaliação nova', true, sqlerrm); end $$;

reset role;
select teste, case when ok then 'OK' else 'FALHOU' end as resultado, detalhe from resultado;
rollback;
