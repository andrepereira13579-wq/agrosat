-- AgroSat comercial — RLS (um cliente nunca vê o dado de outro), Storage das fotos e planos iniciais

alter table public.plans                  enable row level security;
alter table public.app_settings           enable row level security;
alter table public.organizations          enable row level security;
alter table public.profiles               enable row level security;
alter table public.organization_members   enable row level security;
alter table public.customers              enable row level security;
alter table public.farms                  enable row level security;
alter table public.paddocks               enable row level security;
alter table public.licenses               enable row level security;
alter table public.subscriptions          enable row level security;
alter table public.payments               enable row level security;
alter table public.usage_records          enable row level security;
alter table public.satellite_observations enable row level security;
alter table public.pasture_assessments    enable row level security;
alter table public.field_records          enable row level security;
alter table public.reports                enable row level security;
alter table public.audit_logs             enable row level security;

-- ---------------------------------------------------------------- planos e configurações (vitrine pública; só o admin altera)
create policy plans_ler on public.plans for select to anon, authenticated using (active or public.is_platform_admin());
create policy plans_admin on public.plans for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy settings_ler on public.app_settings for select to authenticated using (true);
create policy settings_admin on public.app_settings for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- ---------------------------------------------------------------- organização e pessoas
create policy org_ler on public.organizations for select to authenticated
  using (public.is_member(id) or public.is_platform_admin());
create policy org_editar on public.organizations for update to authenticated
  using (public.can_manage(id) or public.is_platform_admin()) with check (public.can_manage(id) or public.is_platform_admin());
-- criação só pela função criar_organizacao(); exclusão só pelo admin
create policy org_admin_apagar on public.organizations for delete to authenticated using (public.is_platform_admin());

create policy perfil_ler on public.profiles for select to authenticated using (
  id = auth.uid() or public.is_platform_admin()
  or exists (select 1 from public.organization_members a join public.organization_members b using (organization_id)
             where a.user_id = auth.uid() and b.user_id = profiles.id));
create policy perfil_editar on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_platform_admin()) with check (id = auth.uid() or public.is_platform_admin());

create policy membros_ler on public.organization_members for select to authenticated
  using (public.is_member(organization_id) or public.is_platform_admin());
create policy membros_incluir on public.organization_members for insert to authenticated
  with check ((public.can_manage(organization_id) and role <> 'owner') or public.is_platform_admin());
create policy membros_editar on public.organization_members for update to authenticated
  using ((public.can_manage(organization_id) and role <> 'owner') or public.is_platform_admin())
  with check ((public.can_manage(organization_id) and role <> 'owner') or public.is_platform_admin());
create policy membros_remover on public.organization_members for delete to authenticated
  using ((public.can_manage(organization_id) and role <> 'owner') or user_id = auth.uid() and role <> 'owner' or public.is_platform_admin());

-- ---------------------------------------------------------------- dados da organização (ler: membros; gravar: owner/admin/técnico)
create policy c_ler on public.customers for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy c_ins on public.customers for insert to authenticated with check (public.can_write(organization_id));
create policy c_upd on public.customers for update to authenticated using (public.can_write(organization_id)) with check (public.can_write(organization_id));
create policy c_del on public.customers for delete to authenticated using (public.can_manage(organization_id));

create policy f_ler on public.farms for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy f_ins on public.farms for insert to authenticated with check (public.can_write(organization_id));
create policy f_upd on public.farms for update to authenticated using (public.can_write(organization_id)) with check (public.can_write(organization_id));
create policy f_del on public.farms for delete to authenticated using (public.can_manage(organization_id));

create policy p_ler on public.paddocks for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy p_ins on public.paddocks for insert to authenticated with check (public.can_write(organization_id));
create policy p_upd on public.paddocks for update to authenticated using (public.can_write(organization_id)) with check (public.can_write(organization_id));
create policy p_del on public.paddocks for delete to authenticated using (public.can_write(organization_id));

create policy so_ler on public.satellite_observations for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy so_ins on public.satellite_observations for insert to authenticated with check (public.can_write(organization_id));
create policy so_del on public.satellite_observations for delete to authenticated using (public.can_manage(organization_id));

create policy pa_ler on public.pasture_assessments for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy pa_ins on public.pasture_assessments for insert to authenticated with check (public.can_write(organization_id));
create policy pa_upd on public.pasture_assessments for update to authenticated using (public.can_write(organization_id)) with check (public.can_write(organization_id));
create policy pa_del on public.pasture_assessments for delete to authenticated using (public.can_write(organization_id));

create policy fr_ler on public.field_records for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy fr_ins on public.field_records for insert to authenticated with check (public.can_write(organization_id));
create policy fr_upd on public.field_records for update to authenticated using (public.can_write(organization_id)) with check (public.can_write(organization_id));
create policy fr_del on public.field_records for delete to authenticated using (public.can_write(organization_id));

create policy r_ler on public.reports for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy r_ins on public.reports for insert to authenticated with check (public.can_write(organization_id));
create policy r_del on public.reports for delete to authenticated using (public.can_manage(organization_id));

create policy u_ler on public.usage_records for select to authenticated using (public.can_manage(organization_id) or public.is_platform_admin());
create policy u_ins on public.usage_records for insert to authenticated with check (public.is_member(organization_id) and user_id = auth.uid());

-- ---------------------------------------------------------------- comercial: o cliente só lê; só o administrador do AgroSat altera
create policy l_ler on public.licenses for select to authenticated using (public.is_member(organization_id) or public.is_platform_admin());
create policy l_admin on public.licenses for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy s_ler on public.subscriptions for select to authenticated using (public.can_manage(organization_id) or public.is_platform_admin());
create policy s_admin on public.subscriptions for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy pg_ler on public.payments for select to authenticated using (public.can_manage(organization_id) or public.is_platform_admin());
create policy pg_admin on public.payments for all to authenticated using (public.is_platform_admin()) with check (public.is_platform_admin());

-- auditoria: gravada só pelos gatilhos; leitura pelo admin e pelos gestores da própria organização
create policy a_ler on public.audit_logs for select to authenticated
  using (public.is_platform_admin() or (organization_id is not null and public.can_manage(organization_id)));

-- funções: só quem está logado chama
revoke execute on function public.criar_organizacao(text, text) from public, anon;
revoke execute on function public.minha_licenca(uuid) from public, anon;
revoke execute on function public.license_effective(uuid) from public, anon, authenticated;
grant execute on function public.criar_organizacao(text, text) to authenticated;
grant execute on function public.minha_licenca(uuid) to authenticated;

-- ---------------------------------------------------------------- Storage: fotos e relatórios, pasta = id da organização
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agrosat', 'agrosat', false, 15728640,
        array['image/jpeg','image/png','image/webp','image/heic','application/pdf',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do nothing;

create or replace function public.org_da_pasta(nome text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin return (string_to_array(nome, '/'))[1]::uuid;
exception when others then return null; end $$;

create policy st_ler on storage.objects for select to authenticated
  using (bucket_id = 'agrosat' and (public.is_member(public.org_da_pasta(name)) or public.is_platform_admin()));
create policy st_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'agrosat' and public.can_write(public.org_da_pasta(name)) and public.licenca_liberada(public.org_da_pasta(name)));
create policy st_upd on storage.objects for update to authenticated
  using (bucket_id = 'agrosat' and public.can_write(public.org_da_pasta(name)));
create policy st_del on storage.objects for delete to authenticated
  using (bucket_id = 'agrosat' and public.can_write(public.org_da_pasta(name)));

-- ---------------------------------------------------------------- planos iniciais (preços em branco: definidos no painel)
insert into public.plans (code, name, description, limit_farms, limit_users, features, sort_order) values
 ('basico', 'Básico', 'Produtores individuais', 2, 1,
  '{"ndvi":true,"imagens":true,"historico":true,"clima":true,"relatorio_basico":true}', 1),
 ('profissional', 'Profissional', 'Técnicos, zootecnistas, agrônomos e consultores', 20, 3,
  '{"ndvi":true,"ndre":true,"imagens":true,"historico":true,"clima":true,"piquetes":true,"comparacao":true,"diagnostico":true,"lotacao":true,"balanco_forrageiro":true,"avaliacao_campo":true,"relatorio_completo":true}', 2),
 ('empresarial', 'Empresarial', 'Consultorias, cooperativas e empresas rurais', null, null,
  '{"ndvi":true,"ndre":true,"imagens":true,"historico":true,"clima":true,"piquetes":true,"comparacao":true,"diagnostico":true,"lotacao":true,"balanco_forrageiro":true,"avaliacao_campo":true,"relatorio_completo":true,"clientes":true,"equipes":true,"painel_gerencial":true,"exportacao":true,"relatorio_personalizado":true}', 3)
on conflict (code) do nothing;

insert into public.app_settings (key, value) values
 ('periodo_teste', '{"dias": 14, "plano": "profissional"}'),
 ('tolerancia_padrao', '{"dias": 5}')
on conflict (key) do nothing;
