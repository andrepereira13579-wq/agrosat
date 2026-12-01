-- Permite marcar administrador pelo acesso direto ao banco (SQL Editor / painel, sem usuário logado);
-- pelo app (usuário logado que não é admin) continua bloqueado.
create or replace function public.proteger_admin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.is_platform_admin is distinct from old.is_platform_admin
     and auth.uid() is not null and not public.is_platform_admin() then
    raise exception 'sem permissão para alterar administrador';
  end if;
  return new;
end $$;
revoke execute on function public.proteger_admin() from public, anon, authenticated;
