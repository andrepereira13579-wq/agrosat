-- Correção de segurança: ordem dos gatilhos.
-- O PostgreSQL dispara os gatilhos BEFORE em ordem alfabética do nome. "t_licenca"/"t_limite" rodavam antes de
-- "t_org", então a licença era conferida na organização que o próprio app enviava, e só depois o "t_org"
-- trocava pela organização verdadeira da fazenda. Quem tivesse licença vencida podia enviar o id de outra
-- organização (com licença em dia) e passar pela checagem. Renomeado para "a_org": agora a organização
-- verdadeira é definida primeiro e a licença/limite são conferidos nela.

-- tabelas da migration 2 (dados de campo e monitoramento)
alter trigger t_org on public.paddocks               rename to a_org;
alter trigger t_org on public.satellite_observations rename to a_org;
alter trigger t_org on public.pasture_assessments    rename to a_org;
alter trigger t_org on public.field_records          rename to a_org;

-- tabelas da migration 7 (AgroSat Inteligência)
alter trigger t_org on public.farm_geometrias    rename to a_org;
alter trigger t_org on public.analises           rename to a_org;
alter trigger t_org on public.resultados_agentes rename to a_org;

