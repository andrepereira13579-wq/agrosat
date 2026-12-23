-- AgroSat: registro de uso por cliente (acessos e consultas) e resumo para o painel de licenças.
-- O app chama registrar_uso(); quem é o usuário e a organização é o banco que decide, não o navegador.

create or replace function public.registrar_uso(p_tipo text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_org uuid;
begin
  if v_uid is null then return; end if;
  if p_tipo is null or p_tipo not in ('acesso','imagens','historico','comparacao','situacao','relatorio_completo','resumo',
      'clima','uso_solo','cobertura','tendencia','lotacao','entorno','memorial','relevo_3d','declividade') then
    raise exception 'tipo de uso inválido';
  end if;
  select m.organization_id into v_org from public.organization_members m
   where m.user_id = v_uid order by m.created_at limit 1;
  if v_org is null then return; end if;
  -- reabrir ou recarregar a página em menos de 30 minutos conta como o mesmo acesso
  if p_tipo = 'acesso' and exists (select 1 from public.usage_records u
       where u.organization_id = v_org and u.user_id = v_uid and u.kind = 'acesso' and u.created_at > now() - interval '30 minutes') then
    return;
  end if;
  insert into public.usage_records (organization_id, user_id, kind) values (v_org, v_uid, p_tipo);
end $$;

-- gravação só pela função acima (antes o navegador podia inserir direto, com qualquer quantidade)
drop policy if exists u_ins on public.usage_records;

create or replace function public.admin_uso()
returns table (organization_id uuid, ultimo_acesso timestamptz, acessos bigint, consultas bigint, consultas_30d bigint,
               por_tipo jsonb, contando_desde timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.exigir_admin();
  return query
  select o.id,
    greatest(
      (select max(greatest(s.created_at, s.updated_at, s.refreshed_at at time zone 'UTC'))
         from public.organization_members m join auth.sessions s on s.user_id = m.user_id where m.organization_id = o.id),
      (select max(au.last_sign_in_at) from public.organization_members m join auth.users au on au.id = m.user_id where m.organization_id = o.id),
      (select max(u.created_at) from public.usage_records u where u.organization_id = o.id)),
    (select coalesce(sum(u.quantity), 0)::bigint from public.usage_records u where u.organization_id = o.id and u.kind = 'acesso'),
    (select coalesce(sum(u.quantity), 0)::bigint from public.usage_records u where u.organization_id = o.id and u.kind <> 'acesso'),
    (select coalesce(sum(u.quantity), 0)::bigint from public.usage_records u where u.organization_id = o.id and u.kind <> 'acesso' and u.created_at > now() - interval '30 days'),
    (select coalesce(jsonb_object_agg(x.kind, x.n), '{}'::jsonb) from
       (select u.kind, sum(u.quantity) n from public.usage_records u where u.organization_id = o.id and u.kind <> 'acesso' group by u.kind) x),
    (select min(u.created_at) from public.usage_records u)
  from public.organizations o where o.deleted_at is null;
end $$;

revoke execute on function public.registrar_uso(text), public.admin_uso() from public, anon;
grant execute on function public.registrar_uso(text), public.admin_uso() to authenticated;
