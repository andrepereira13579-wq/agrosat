-- AgroSat comercial — fecha a execução direta (via /rest/v1/rpc) das funções internas.
-- Funções de gatilho: ninguém chama pela API (o gatilho roda independente do EXECUTE).
revoke execute on function public.auditar()               from public, anon, authenticated;
revoke execute on function public.checar_limite_fazendas() from public, anon, authenticated;
revoke execute on function public.checar_limite_usuarios() from public, anon, authenticated;
revoke execute on function public.exigir_licenca()        from public, anon, authenticated;
revoke execute on function public.handle_new_user()       from public, anon, authenticated;
revoke execute on function public.herdar_org_da_fazenda() from public, anon, authenticated;
revoke execute on function public.proteger_admin()        from public, anon, authenticated;
revoke execute on function public.calc_area_ha()          from public, anon, authenticated;
revoke execute on function public.set_updated_at()        from public, anon, authenticated;

-- Funções usadas pelas regras de acesso (RLS): só para quem está logado.
revoke execute on function public.member_role(uuid)      from public, anon;
revoke execute on function public.is_member(uuid)        from public, anon;
revoke execute on function public.can_write(uuid)        from public, anon;
revoke execute on function public.can_manage(uuid)       from public, anon;
revoke execute on function public.licenca_liberada(uuid) from public, anon;
revoke execute on function public.is_platform_admin()    from public, anon;
grant execute on function public.member_role(uuid), public.is_member(uuid), public.can_write(uuid),
  public.can_manage(uuid), public.licenca_liberada(uuid), public.is_platform_admin() to authenticated;

-- Vitrine de planos para visitante sem login: não depende de função nenhuma.
drop policy plans_ler on public.plans;
create policy plans_ler_publico on public.plans for select to anon using (active);
create policy plans_ler on public.plans for select to authenticated using (active or public.is_platform_admin());
