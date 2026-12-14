/* AgroSat — conta do usuário (Fase 4): login, cadastro, recuperação de senha,
   criação da organização com período de teste e menu da conta.
   Quem decide o que cada um pode fazer é o banco (regras de acesso no Supabase);
   esta tela só mostra o que o servidor responde. */
(function () {
  const CFG = window.AGROSAT_SUPABASE;
  if (!CFG || !CFG.url || !CFG.key || !window.supabase) return;   // sem configuração: app funciona como antes

  const sb = window.supabase.createClient(CFG.url, CFG.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'agrosat.auth' }
  });
  const conta = window.AgroConta = { sb, user: null, perfil: null, org: null, papel: null, licenca: null, pronto: false };
  const el = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const voltaPara = () => location.origin + location.pathname;

  const ERROS = [
    [/invalid login credentials/i, 'E-mail ou senha incorretos.'],
    [/email not confirmed/i, 'Seu e-mail ainda não foi confirmado. Abra o link que enviamos para ele.'],
    [/user already registered|already been registered/i, 'Já existe uma conta com este e-mail. Use "Entrar" ou "Esqueci a senha".'],
    [/password should be at least|weak password/i, 'A senha precisa ter pelo menos 8 caracteres, com letras e números.'],
    [/email address not authorized|email_address_not_authorized/i, 'O cadastro com este e-mail ainda não está liberado. Fale com o suporte da André Zootec.'],
    [/rate limit|too many requests|security purposes/i, 'Muitas tentativas seguidas. Espere alguns minutos e tente de novo.'],
    [/unable to validate email|invalid email/i, 'E-mail inválido.'],
    [/failed to fetch|network/i, 'Sem conexão com o servidor. Verifique a internet.'],
    [/você já é dono de uma organização/i, 'Você já tem uma organização cadastrada.'],
  ];
  const traduz = e => { const m = (e && (e.message || e.error_description || e)) + ''; const t = ERROS.find(([r]) => r.test(m)); return t ? t[1] : m; };

  // ------------------------------------------------------------ tela de acesso
  const gate = document.createElement('div');
  gate.className = 'authgate'; gate.id = 'authGate'; gate.hidden = true;
  gate.innerHTML = `
  <div class="authcard">
    <div class="authbrand"><img class="authlogo" src="logo.webp" alt="AgroSat — pasto e lavoura por satélite" width="900" height="288"></div>
    <div class="seg authseg" id="auSeg"><button data-m="entrar" class="on" type="button">Entrar</button><button data-m="criar" type="button">Criar conta</button></div>
    <form id="auForm" autocomplete="on">
      <label data-so="criar">Seu nome <input id="auNome" autocomplete="name" placeholder="Ex.: André Silva Pereira"></label>
      <label data-so="entrar criar recuperar">E-mail <input id="auEmail" type="email" autocomplete="email" inputmode="email" required placeholder="seu@email.com"></label>
      <label data-so="entrar criar novasenha">Senha <input id="auSenha" type="password" autocomplete="current-password" minlength="8" placeholder="mínimo 8 caracteres"></label>
      <label data-so="criar novasenha">Repita a senha <input id="auSenha2" type="password" autocomplete="new-password" minlength="8"></label>
      <label class="chk" data-so="criar"><input type="checkbox" id="auAceite"> Li e aceito os termos de uso e a política de privacidade</label>
      <p class="authmsg" id="auMsg" hidden></p>
      <button class="btn full" id="auBtn" type="submit">Entrar</button>
    </form>
    <p class="authlinks">
      <a href="#" id="auEsqueci" data-so="entrar">Esqueci a senha</a>
      <a href="#" id="auVoltar" data-so="recuperar novasenha" hidden>← Voltar para o login</a>
    </p>
  </div>
  <div class="authcard" id="orgCard" hidden>
    <div class="authbrand"><img class="authlogo" src="logo.webp" alt="AgroSat" width="900" height="288">Bem-vindo ao AgroSat</div>
    <p class="hint">Falta só um passo: diga em nome de quem as fazendas serão cadastradas. Você ganha <b id="orgDias">14</b> dias de teste grátis com todas as funções do plano Profissional.</p>
    <form id="orgForm">
      <label>Nome da propriedade, empresa ou consultoria <input id="orgNome" required placeholder="Ex.: André Zootec"></label>
      <label>Você é <select id="orgTipo">
        <option value="produtor">Produtor rural</option>
        <option value="consultoria">Técnico / consultoria</option>
        <option value="empresa">Empresa rural</option>
        <option value="cooperativa">Cooperativa</option>
      </select></label>
      <p class="authmsg" id="orgMsg" hidden></p>
      <button class="btn full" type="submit">Começar o teste grátis</button>
    </form>
    <p class="authlinks"><a href="#" id="orgSair">Sair</a></p>
  </div>
  <div class="authcard" id="auEspera" hidden>
    <div class="authbrand"><img class="authlogo" src="logo.webp" alt="AgroSat" width="900" height="288"></div>
    <p class="hint" id="auEsperaTxt" style="text-align:center">Conectando ao servidor…</p>
    <button class="btn full" id="auTentar" type="button" hidden>Tentar de novo</button>
  </div>`;
  document.body.appendChild(gate);

  let modo = 'entrar';
  function setModo(m) {
    modo = m;
    gate.querySelectorAll('#auSeg button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
    el('auSeg').hidden = (m === 'recuperar' || m === 'novasenha');
    gate.querySelectorAll('[data-so]').forEach(x => { x.hidden = !x.dataset.so.split(' ').includes(m); });
    el('auEmail').required = m !== 'novasenha';
    el('auSenha').autocomplete = m === 'entrar' ? 'current-password' : 'new-password';
    el('auBtn').textContent = { entrar: 'Entrar', criar: 'Criar conta', recuperar: 'Enviar link de nova senha', novasenha: 'Salvar nova senha' }[m];
    msg('');
  }
  function msg(t, ok) { const m = el('auMsg'); m.hidden = !t; m.textContent = t || ''; m.classList.toggle('ok', !!ok); }
  function ocupado(b, on) { b.disabled = on; if (on) { b.dataset.t = b.textContent; b.textContent = 'Aguarde…'; } else if (b.dataset.t) b.textContent = b.dataset.t; }

  gate.querySelectorAll('#auSeg button').forEach(b => b.onclick = () => setModo(b.dataset.m));
  el('auEsqueci').onclick = e => { e.preventDefault(); setModo('recuperar'); };
  el('auVoltar').onclick = e => { e.preventDefault(); setModo('entrar'); if (conta.user) carregar(); };
  el('orgSair').onclick = e => { e.preventDefault(); sair(); };

  el('auForm').onsubmit = async e => {
    e.preventDefault();
    const btn = el('auBtn'), email = el('auEmail').value.trim(), senha = el('auSenha').value, senha2 = el('auSenha2').value;
    if ((modo === 'criar' || modo === 'novasenha') && senha !== senha2) return msg('As duas senhas não são iguais.');
    if ((modo === 'criar' || modo === 'novasenha') && !(senha.length >= 8 && /\d/.test(senha) && /[a-z]/i.test(senha))) return msg('A senha precisa ter pelo menos 8 caracteres, com letras e números.');
    if (modo === 'criar' && !el('auAceite').checked) return msg('Para criar a conta, marque que aceita os termos de uso.');
    ocupado(btn, true);
    try {
      if (modo === 'entrar') {
        const { error } = await sb.auth.signInWithPassword({ email, password: senha });
        if (error) throw error;
      } else if (modo === 'criar') {
        const { data, error } = await sb.auth.signUp({
          email, password: senha,
          options: { data: { full_name: el('auNome').value.trim() || null, aceite_termos: new Date().toISOString() }, emailRedirectTo: voltaPara() }
        });
        if (error) throw error;
        if (!data.session) { setModo('entrar'); el('auEmail').value = email; msg('Conta criada! Enviamos um link de confirmação para ' + email + '. Abra o e-mail, toque no link e depois entre aqui.', true); }
      } else if (modo === 'recuperar') {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: voltaPara() });
        if (error) throw error;
        msg('Se houver uma conta com este e-mail, enviamos um link para criar uma nova senha.', true);
      } else if (modo === 'novasenha') {
        const { error } = await sb.auth.updateUser({ password: senha });
        if (error) throw error;
        history.replaceState(null, '', voltaPara());
        msg('Senha alterada.', true);
        await carregar();
      }
    } catch (err) { msg(traduz(err)); }
    ocupado(btn, false);
  };

  el('orgForm').onsubmit = async e => {
    e.preventDefault();
    const b = e.submitter || el('orgForm').querySelector('button'); ocupado(b, true);
    const m = el('orgMsg'); m.hidden = true;
    const { error } = await sb.rpc('criar_organizacao', { p_nome: el('orgNome').value.trim(), p_tipo: el('orgTipo').value });
    ocupado(b, false);
    if (error) { m.hidden = false; m.textContent = traduz(error); return; }
    await carregar();
  };

  // ------------------------------------------------------------ estado da conta
  async function carregar() {
    const { data: { session } } = await sb.auth.getSession();
    conta.user = session ? session.user : null;
    if (!conta.user) { conta.org = conta.licenca = conta.perfil = null; mostrar('login'); return; }

    const [perfil, membro] = await Promise.all([
      sb.from('profiles').select('full_name, is_platform_admin').eq('id', conta.user.id).maybeSingle(),
      sb.from('organization_members').select('role, organizations(id, name, kind)').eq('user_id', conta.user.id)
        .order('created_at', { ascending: true }).limit(1).maybeSingle()
    ]);
    if (perfil.error || membro.error) { mostrar('login'); msg(traduz(perfil.error || membro.error)); return; }
    conta.perfil = perfil.data || {};
    conta.org = membro.data && membro.data.organizations;
    conta.papel = membro.data && membro.data.role;

    if (!conta.org) {
      const s = await sb.from('app_settings').select('value').eq('key', 'periodo_teste').maybeSingle();
      if (s.data && s.data.value && s.data.value.dias) el('orgDias').textContent = s.data.value.dias;
      el('orgNome').value = el('orgNome').value || conta.perfil.full_name || '';
      mostrar('org'); return;
    }
    const lic = await sb.rpc('minha_licenca', { org: conta.org.id });
    conta.licenca = (lic.data && lic.data[0]) || null;
    conta.pronto = true;
    mostrar('app');
    document.dispatchEvent(new CustomEvent('agrosat:conta', { detail: conta }));
  }

  function mostrar(qual) {
    gate.hidden = qual === 'app';
    gate.querySelector('.authcard').hidden = qual !== 'login';
    el('orgCard').hidden = qual !== 'org';
    el('auEspera').hidden = true;
    document.body.classList.toggle('semconta', qual !== 'app');
    atualizarCabecalho();
  }

  // ------------------------------------------------------------ cabeçalho, aviso de licença e menu da conta
  const btnConta = document.createElement('button');
  btnConta.className = 'btn ghost icon'; btnConta.id = 'btnConta'; btnConta.title = 'Minha conta'; btnConta.textContent = '👤';
  const barra = document.querySelector('.farmbar'); if (barra) barra.appendChild(btnConta);
  const aviso = document.createElement('div'); aviso.className = 'licaviso'; aviso.id = 'licAviso'; aviso.hidden = true;
  const top = document.querySelector('header.top'); if (top) top.after(aviso);

  const NOME_STATUS = { ativa: 'Ativa', teste: 'Teste grátis', pendente: 'Pagamento pendente', suspensa: 'Suspensa', expirada: 'Vencida', cancelada: 'Cancelada' };
  const dataBR = iso => iso ? new Date(iso).toLocaleDateString('pt-BR') : '—';
  const diasAte = iso => iso ? Math.ceil((new Date(iso) - Date.now()) / 864e5) : null;

  function atualizarCabecalho() {
    btnConta.hidden = !conta.user;
    const l = conta.licenca;
    if (!conta.pronto || !l) { aviso.hidden = true; return; }
    const d = diasAte(l.expires_at);
    let t = '', grave = false;
    if (l.status === 'teste') t = d != null && d >= 0 ? `Teste grátis: ${d === 0 ? 'termina hoje' : 'faltam ' + d + ' dia' + (d > 1 ? 's' : '')}.` : 'Teste grátis.';
    else if (l.status === 'ativa' && d != null && d <= 7) t = d >= 0 ? `Sua licença vence em ${d} dia${d === 1 ? '' : 's'} (${dataBR(l.expires_at)}).` : `Licença vencida em ${dataBR(l.expires_at)}: está no prazo de tolerância.`;
    else if (!['ativa', 'teste'].includes(l.status)) { grave = true; t = `Licença ${NOME_STATUS[l.status] ? NOME_STATUS[l.status].toLowerCase() : l.status}. Seus dados estão guardados, mas novos registros estão bloqueados até renovar.`; }
    aviso.hidden = !t; aviso.classList.toggle('grave', grave);
    aviso.innerHTML = t ? esc(t) + ' <a href="#" id="licVer">Ver plano</a>' : '';
    const v = el('licVer'); if (v) v.onclick = ev => { ev.preventDefault(); abrirMenu(); };
  }

  const menu = document.createElement('div');
  menu.className = 'modal'; menu.id = 'contaModal'; menu.hidden = true;
  document.body.appendChild(menu);
  function abrirMenu() {
    const l = conta.licenca || {}, u = conta.user || {}, o = conta.org || {};
    const lim = (usado, max) => max == null ? `${usado ?? 0} (sem limite)` : `${usado ?? 0} de ${max}`;
    menu.innerHTML = `
    <div class="card">
      <h3>👤 Minha conta</h3>
      <div class="contagrid">
        <span>Nome</span><b>${esc(conta.perfil && conta.perfil.full_name || '—')}</b>
        <span>E-mail</span><b>${esc(u.email)}</b>
        <span>Organização</span><b>${esc(o.name || '—')}</b>
        <span>Seu papel</span><b>${esc({ owner: 'Dono', admin: 'Administrador', tecnico: 'Técnico', leitor: 'Somente leitura' }[conta.papel] || '—')}</b>
        <span>Plano</span><b>${esc(l.plan_name || '—')}</b>
        <span>Situação</span><b class="st-${esc(l.status)}">${esc(NOME_STATUS[l.status] || l.status || '—')}</b>
        <span>Válida até</span><b>${dataBR(l.expires_at)}</b>
        <span>Propriedades</span><b>${lim(l.farms_used, l.limit_farms)}</b>
        <span>Usuários</span><b>${lim(l.users_used, l.limit_users)}</b>
      </div>
      ${conta.perfil && conta.perfil.is_platform_admin ? '<p class="hint">✅ Você é administrador do AgroSat.</p>' : ''}
      <p class="hint">Para renovar ou mudar de plano, fale com o suporte da André Zootec.</p>
      <div class="actions">
        <button class="btn ghost" id="ctSenha">Trocar senha</button>
        <button class="btn danger" id="ctSair">Sair</button>
        <button class="btn" id="ctFechar">Fechar</button>
      </div>
    </div>`;
    menu.hidden = false;
    el('ctFechar').onclick = () => menu.hidden = true;
    el('ctSair').onclick = () => { menu.hidden = true; sair(); };
    el('ctSenha').onclick = () => { menu.hidden = true; mostrar('login'); setModo('novasenha'); };
  }
  btnConta.onclick = abrirMenu;
  menu.addEventListener('click', e => { if (e.target === menu) menu.hidden = true; });

  async function sair() {
    await sb.auth.signOut();
    Object.assign(conta, { user: null, perfil: null, org: null, papel: null, licenca: null, pronto: false });
    setModo('entrar'); mostrar('login');
  }

  // ------------------------------------------------------------ início
  sb.auth.onAuthStateChange((evento) => {
    if (evento === 'PASSWORD_RECOVERY') { mostrar('login'); setModo('novasenha'); return; }
    if (evento === 'SIGNED_IN' || evento === 'SIGNED_OUT') setTimeout(() => { if (modo !== 'novasenha') carregar(); }, 0);
  });
  setModo('entrar');
  if (/type=recovery/.test(location.hash)) { mostrar('login'); setModo('novasenha'); }
  else iniciar();

  // Abre a conta mostrando "Conectando…". Se o servidor não responder (sem internet, servidor fora do ar),
  // avisa e oferece "Tentar de novo" em vez de deixar a tela vazia.
  function iniciar() {
    gate.hidden = false; gate.querySelector('.authcard').hidden = true; el('orgCard').hidden = true;
    const txt = el('auEsperaTxt'), bt = el('auTentar');
    el('auEspera').hidden = false; txt.textContent = 'Conectando ao servidor…'; bt.hidden = true;
    const falhou = t => { if (el('auEspera').hidden) return; txt.textContent = t; bt.hidden = false; };
    const relogio = setTimeout(() => falhou('O servidor não respondeu. Verifique a internet e toque em "Tentar de novo".'), 15000);
    carregar().then(() => clearTimeout(relogio), e => { clearTimeout(relogio); falhou('Não foi possível abrir sua conta: ' + traduz(e)); });
  }
  el('auTentar').onclick = iniciar;
})();
