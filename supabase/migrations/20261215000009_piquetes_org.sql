-- AgroSat comercial — correção: herdar_org_da_fazenda lia new.paddock_id também na tabela paddocks (que não tem esse campo),
-- porque o PL/pgSQL avalia a condição inteira; todo insert de piquete falhava. Agora é um IF aninhado.
create or replace function public.herdar_org_da_fazenda() returns trigger
language plpgsql security definer set search_path = '' as $$
declare org uuid;
begin
  select f.organization_id into org from public.farms f where f.id = new.farm_id;
  if org is null then raise exception 'fazenda inexistente'; end if;
  new.organization_id := org;
  if tg_table_name <> 'paddocks' then
    if new.paddock_id is not null then
      perform 1 from public.paddocks p where p.id = new.paddock_id and p.farm_id = new.farm_id;
      if not found then raise exception 'piquete não pertence a esta fazenda'; end if;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.herdar_org_da_fazenda() from public, anon, authenticated;
