/* AgroSat — conta do usuário (Fase 4): login, cadastro, recuperação de senha,
   criação da organização com período de teste e menu da conta.
   Quem decide o que cada um pode fazer é o banco (regras de acesso no Supabase);
   esta tela só mostra o que o servidor responde. */
(function () {
  const CFG = window.AGROSAT_SUPABASE;
  if (!CFG || !CFG.url || !CFG.key || !window.supabase) return;   // sem configuração: app funciona como antes

  // Rede fraca: nenhum pedido fica pendurado para sempre (12 s e desiste, para poder tentar de novo).
  const fetchComPrazo = (url, op = {}) => {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 12000), s = op.signal;
    if (s) { if (s.aborted) c.abort(); else s.addEventListener('abort', () => c.abort(), { once: true }); }
    return fetch(url, { ...op, signal: c.signal }).finally(() => clearTimeout(t));
  };
  const sb = window.supabase.createClient(CFG.url, CFG.key, {
    global: { fetch: fetchComPrazo },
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
    [/provider is not enabled|unsupported provider/i, 'Este tipo de acesso ainda não está liberado. Use "Continuar com e-mail".'],
    [/access_denied|user denied|cancel/i, 'O acesso foi cancelado. Escolha uma opção para entrar.'],
    [/failed to fetch|load failed|network|abort|timed? ?out/i, 'A internet falhou antes de chegar ao servidor. Verifique o sinal e tente de novo.'],
    [/você já é dono de uma organização/i, 'Você já tem uma organização cadastrada.'],
  ];
  const traduz = e => { const m = (e && (e.message || e.error_description || e)) + ''; const t = ERROS.find(([r]) => r.test(m)); return t ? t[1] : m; };

  // Falha de internet (não é senha errada nem conta bloqueada): "Load failed" é o texto do Safari.
  const ehRede = e => !!e && (e.name === 'AuthRetryableFetchError' || /failed to fetch|load failed|network|abort|timed? ?out/i.test((e.message || e) + ''));
  const seRede = e => { if (ehRede(e)) throw e; };

  // ------------------------------------------------------------ tela de acesso
  const gate = document.createElement('div');
  gate.className = 'authgate'; gate.id = 'authGate'; gate.hidden = true;
  gate.innerHTML = `
  <svg class="authart" viewBox="-400 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="auCeu" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#050b1a"/><stop offset=".45" stop-color="#12234a"/>
        <stop offset=".72" stop-color="#3a3566"/><stop offset=".9" stop-color="#c9773f"/><stop offset="1" stop-color="#f0b066"/>
      </linearGradient>
      <radialGradient id="auSol"><stop offset="0" stop-color="#ffe3a3"/><stop offset=".35" stop-color="#ffc56b" stop-opacity=".85"/><stop offset="1" stop-color="#ff9a3c" stop-opacity="0"/></radialGradient>
      <linearGradient id="auChao" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f6b2a"/><stop offset=".35" stop-color="#173b1c"/><stop offset="1" stop-color="#0a110d"/></linearGradient>
      <linearGradient id="auFim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a110d" stop-opacity="0"/><stop offset="1" stop-color="#0a110d"/></linearGradient>
    </defs>
    <rect x="-400" width="1200" height="560" fill="url(#auCeu)"/>
    <g fill="#fff"><circle cx="40" cy="60" r="1.2" opacity=".8"/><circle cx="120" cy="110" r="1" opacity=".6"/><circle cx="210" cy="40" r="1.3" opacity=".9"/><circle cx="330" cy="90" r="1" opacity=".7"/><circle cx="370" cy="200" r="1.1" opacity=".5"/><circle cx="60" cy="230" r="1" opacity=".5"/><circle cx="260" cy="160" r=".9" opacity=".6"/><circle cx="160" cy="250" r=".8" opacity=".4"/><circle cx="300" cy="300" r=".9" opacity=".35"/><circle cx="-250" cy="80" r="1.2" opacity=".8"/><circle cx="-120" cy="190" r="1" opacity=".6"/><circle cx="-320" cy="260" r="1" opacity=".5"/><circle cx="520" cy="70" r="1.2" opacity=".8"/><circle cx="650" cy="180" r="1" opacity=".6"/><circle cx="740" cy="300" r="1" opacity=".45"/></g>
    <path d="M-400 420 Q200 60 800 300" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="1.2" stroke-dasharray="3 6"/>
    <circle cx="282" cy="535" r="120" fill="url(#auSol)"/>
    <circle cx="282" cy="535" r="26" fill="#ffe7b0"/>
    <path d="M-420 560 Q200 490 820 560 V800 H-420Z" fill="url(#auChao)"/>
    <g opacity=".9">
      <path d="M200 528 L-760 800 H-640Z" fill="#a6e36a" opacity=".35"/>
      <path d="M200 528 L-440 800 H-340Z" fill="#3ecf6e" opacity=".45"/>
      <path d="M200 528 L-120 800 H-40Z" fill="#3ecf6e" opacity=".55"/>
      <path d="M200 528 L40 800 H120Z" fill="#a6e36a" opacity=".45"/>
      <path d="M200 528 L200 800 H280Z" fill="#3ecf6e" opacity=".5"/>
      <path d="M200 528 L360 800 H440Z" fill="#a6e36a" opacity=".4"/>
      <path d="M200 528 L520 800 H600Z" fill="#3ecf6e" opacity=".45"/>
      <path d="M200 528 L740 800 H840Z" fill="#a6e36a" opacity=".4"/>
      <path d="M200 528 L1040 800 H1160Z" fill="#3ecf6e" opacity=".35"/>
    </g>
    <rect x="-400" y="560" width="1200" height="240" fill="url(#auFim)"/>
  </svg>
  <div class="authcard authlogin" id="auLogin">
    <div class="authbrand"><img class="authlogo" src="logo.webp" alt="AgroSat — pasto e lavoura por satélite" width="900" height="288"></div>
    <div class="aupainel">
      <p class="autitulo" id="auTitulo" hidden></p>
      <div class="auopcoes" data-so="inicio">
        <button class="aubtn" type="button" data-prov="google" hidden><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Continuar com Google<span class="auult">Último usado</span></button>
        <button class="aubtn" type="button" data-prov="apple" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1zM13.9 5c.7-.9 1.2-2 1-3.2-1 .1-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.2.1 2.4-.6 3.1-1.5z"/></svg>Continuar com Apple<span class="auult">Último usado</span></button>
        <button class="aubtn email" type="button" id="auComEmail" data-prov="email"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="M3 5h18v14H3zM3 6l9 7 9-7"/></svg>Continuar com e-mail<span class="auult">Último usado</span></button>
      </div>
      <form id="auForm" autocomplete="on" data-so="entrar criar recuperar novasenha">
        <label data-so="criar">Seu nome <input id="auNome" autocomplete="name" placeholder="Ex.: André Silva Pereira"></label>
        <label data-so="entrar criar recuperar">E-mail <input id="auEmail" type="email" autocomplete="email" inputmode="email" required placeholder="seu@email.com"></label>
        <label data-so="entrar criar novasenha">Senha <input id="auSenha" type="password" autocomplete="current-password" minlength="8" placeholder="mínimo 8 caracteres"></label>
        <label data-so="criar novasenha">Repita a senha <input id="auSenha2" type="password" autocomplete="new-password" minlength="8"></label>
        <button class="btn full" id="auBtn" type="submit">Entrar</button>
      </form>
      <p class="authmsg" id="auMsg" hidden></p>
      <p class="authlinks" data-so="entrar criar recuperar novasenha">
        <a href="#" id="auVoltar">← Outras opções</a>
        <a href="#" id="auEsqueci" data-so="entrar">Esqueci a senha</a>
        <a href="#" id="auCriar" data-so="entrar">Criar conta</a>
        <a href="#" id="auJaTenho" data-so="criar recuperar">Já tenho conta</a>
      </p>
      <p class="aulegal" data-so="inicio entrar criar">Ao continuar, você aceita os <a href="termos.html" target="_blank" rel="noopener">Termos de uso</a> e a <a href="privacidade.html" target="_blank" rel="noopener">Política de privacidade</a>.</p>
    </div>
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

  // Telas: inicio (botões Google/Apple/e-mail) → entrar | criar | recuperar; novasenha vem do link do e-mail ou do menu.
  // Google e Apple só aparecem se estiverem ligados no Supabase (consulta /auth/v1/settings);
  // sem eles, a tela abre direto no formulário de e-mail.
  let modo = 'entrar', SOCIAL = [], mexeu = false;
  const ULTIMO = 'agrosat.ultimoAcesso';
  const ultimo = () => { try { return localStorage.getItem(ULTIMO) || ''; } catch (e) { return ''; } };
  function setModo(m) {
    if (m === 'inicio' && !SOCIAL.length) m = 'entrar';
    modo = m;
    gate.querySelectorAll('#auLogin [data-so]').forEach(x => { x.hidden = !x.dataset.so.split(' ').includes(m); });
    el('auVoltar').hidden = m === 'novasenha' ? !conta.user : !SOCIAL.length || m === 'recuperar';
    el('auVoltar').textContent = m === 'novasenha' ? '← Voltar' : '← Outras opções';
    el('auEmail').required = m !== 'novasenha';
    el('auSenha').autocomplete = m === 'entrar' ? 'current-password' : 'new-password';
    el('auBtn').textContent = { entrar: 'Entrar', criar: 'Criar conta', recuperar: 'Enviar link de nova senha', novasenha: 'Salvar nova senha' }[m] || '';
    const tit = { criar: 'Criar conta', recuperar: 'Nova senha: informe seu e-mail', novasenha: 'Escolha uma nova senha' }[m];
    el('auTitulo').hidden = !tit; el('auTitulo').textContent = tit || '';
    const u = ultimo();
    gate.querySelectorAll('.aubtn').forEach(b => b.classList.toggle('ult', SOCIAL.length > 0 && b.dataset.prov === u));
    msg('');
  }
  function msg(t, ok) { const m = el('auMsg'); m.hidden = !t; m.textContent = t || ''; m.classList.toggle('ok', !!ok); }
  function ocupado(b, on) { b.disabled = on; if (on) { b.dataset.t = b.textContent; b.textContent = 'Aguarde…'; } else if (b.dataset.t) b.textContent = b.dataset.t; }

  async function provedores() {
    try {
      const r = await fetch(CFG.url + '/auth/v1/settings', { headers: { apikey: CFG.key } });
      const ext = (await r.json()).external || {};
      SOCIAL = ['google', 'apple'].filter(p => ext[p]);
    } catch (e) { SOCIAL = []; }
    SOCIAL.forEach(p => { gate.querySelector('.aubtn[data-prov="' + p + '"]').hidden = false; });
    if (SOCIAL.length && modo === 'entrar' && !mexeu) {
      const m = el('auMsg'), t = m.hidden ? '' : m.textContent, ok = m.classList.contains('ok');
      setModo('inicio'); if (t) msg(t, ok);
    }
  }
  el('auForm').addEventListener('input', () => { mexeu = true; });
  gate.querySelectorAll('.aubtn[data-prov="google"], .aubtn[data-prov="apple"]').forEach(b => b.onclick = async () => {
    ocupado(b, true); msg('');
    const { error } = await sb.auth.signInWithOAuth({ provider: b.dataset.prov, options: { redirectTo: voltaPara() } });
    if (error) { ocupado(b, false); msg(traduz(error)); }   // sem erro, o navegador vai para o Google/Apple e volta logado
  });
  el('auComEmail').onclick = () => { setModo('entrar'); el('auEmail').focus(); };
  el('auEsqueci').onclick = e => { e.preventDefault(); setModo('recuperar'); };
  el('auCriar').onclick = e => { e.preventDefault(); setModo('criar'); };
  el('auJaTenho').onclick = e => { e.preventDefault(); setModo('entrar'); };
  el('auVoltar').onclick = e => { e.preventDefault(); if (modo === 'novasenha' && conta.user) { setModo('inicio'); recarregar(); } else setModo('inicio'); };
  el('orgSair').onclick = e => { e.preventDefault(); sair(); };

  el('auForm').onsubmit = async e => {
    e.preventDefault();
    const btn = el('auBtn'), email = el('auEmail').value.trim(), senha = el('auSenha').value, senha2 = el('auSenha2').value;
    if ((modo === 'criar' || modo === 'novasenha') && senha !== senha2) return msg('As duas senhas não são iguais.');
    if ((modo === 'criar' || modo === 'novasenha') && !(senha.length >= 8 && /\d/.test(senha) && /[a-z]/i.test(senha))) return msg('A senha precisa ter pelo menos 8 caracteres, com letras e números.');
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
    const { data: { session }, error: erroSessao } = await sb.auth.getSession();
    seRede(erroSessao);   // sem internet não dá para saber se a sessão vale: não manda para o login
    conta.user = session ? session.user : null;
    if (!conta.user) { conta.org = conta.licenca = conta.perfil = null; mostrar('login'); return; }
    try { const pv = (conta.user.app_metadata || {}).provider; if (pv) localStorage.setItem(ULTIMO, pv); } catch (e) { /* modo privado */ }

    const [perfil, membro] = await Promise.all([
      sb.from('profiles').select('full_name, is_platform_admin').eq('id', conta.user.id).maybeSingle(),
      sb.from('organization_members').select('role, organizations(id, name, kind)').eq('user_id', conta.user.id)
        .order('created_at', { ascending: true }).limit(1).maybeSingle()
    ]);
    seRede(perfil.error); seRede(membro.error);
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
    seRede(lic.error);
    conta.licenca = (lic.data && lic.data[0]) || null;
    conta.pronto = true;
    mostrar('app');
    registrarUso('acesso');
    document.dispatchEvent(new CustomEvent('agrosat:conta', { detail: conta }));
  }

  // ------------------------------------------------------------ registro de uso (aparece no painel de licenças)
  // Só o tipo da ação vai para o servidor: nenhum dado da fazenda. Falha aqui nunca atrapalha o app.
  function registrarUso(tipo) {
    if (!conta.pronto) return;
    try { sb.rpc('registrar_uso', { p_tipo: tipo }).then(() => { }, () => { }); } catch (e) { /* sem internet */ }
  }
  window.registrarUso = registrarUso;
  const USO_BOTOES = { btnSerie: 'historico', btnCompare: 'comparacao', btnReport: 'resumo', clBtn: 'clima', mbBtn: 'uso_solo', mb2008: 'uso_solo', cobBtn: 'cobertura',
    tdvBtn: 'tendencia', tdBtn: 'declividade', lotBtn: 'lotacao', btnEntorno: 'entorno', btnMemo: 'memorial', btn3D: 'relevo_3d' };
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('button[id]'); if (b && !b.disabled && USO_BOTOES[b.id] && typeof farm === 'function' && farm()) registrarUso(USO_BOTOES[b.id]); }, true);
  // volta ao app deixado aberto (celular): o servidor só conta outro acesso depois de 30 min
  document.addEventListener('visibilitychange', () => { if (!document.hidden) registrarUso('acesso'); });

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
    setModo('inicio'); mostrar('login');
  }

  // ------------------------------------------------------------ início
  sb.auth.onAuthStateChange((evento) => {
    if (evento === 'PASSWORD_RECOVERY') { mostrar('login'); setModo('novasenha'); return; }
    if (evento === 'SIGNED_IN' || evento === 'SIGNED_OUT') setTimeout(() => { if (modo !== 'novasenha') recarregar(); }, 0);
  });
  setModo('entrar'); provedores();
  // Volta do Google/Apple com erro (ex.: a pessoa cancelou): mostra o motivo e limpa o endereço.
  const qErro = new URLSearchParams(location.search + '&' + location.hash.slice(1));
  if (qErro.get('error')) {
    const t = traduz(qErro.get('error_description') || qErro.get('error'));
    history.replaceState(null, '', voltaPara());
    setTimeout(() => msg(t), 0);
  }
  if (/type=recovery/.test(location.hash)) { mostrar('login'); setModo('novasenha'); }
  else iniciar();

  // Abre a conta mostrando "Conectando…". Se a internet falhar, tenta de novo sozinho algumas vezes e só
  // então oferece o botão. A pessoa continua com a conta aberta: falha de rede nunca leva para o login.
  function iniciar() {
    const vez = iniciar.vez = (iniciar.vez || 0) + 1, atual = () => vez === iniciar.vez;
    const ESPERAS = [1500, 3000, 6000];
    gate.hidden = false; gate.querySelector('.authcard').hidden = true; el('orgCard').hidden = true;
    const txt = el('auEsperaTxt'), bt = el('auTentar');
    el('auEspera').hidden = false; txt.textContent = 'Conectando ao servidor…'; bt.hidden = true;
    const falhou = t => { if (!atual() || el('auEspera').hidden) return; txt.textContent = t; bt.hidden = false; };
    const lento = setTimeout(() => falhou('A internet está fraca. Ainda estou tentando abrir sua conta…'), 9000);
    // A biblioteca guarda a última falha de renovação da sessão e a repete por um tempo, mesmo com a rede de volta.
    const tentar = n => (sb.auth.lastRefreshFailure = null, carregar()).then(() => clearTimeout(lento), e => {
      if (!atual()) { clearTimeout(lento); return; }
      if (ehRede(e) && n < ESPERAS.length) {
        falhou('A internet falhou. Tentando de novo (' + (n + 2) + ' de ' + (ESPERAS.length + 1) + ')…');
        setTimeout(() => { if (atual() && !conta.pronto) tentar(n + 1); }, ESPERAS[n]);
        return;
      }
      clearTimeout(lento);
      falhou(ehRede(e) ? 'Sem conexão com o servidor. Sua conta continua aberta neste aparelho: assim que o sinal voltar, toque em "Tentar de novo".'
        : 'Não foi possível abrir sua conta: ' + traduz(e));
    });
    tentar(0);
  }
  // Atualiza a conta (login, volta ao app). Com o app já aberto, falha de internet não interrompe o uso.
  function recarregar() {
    if (!conta.pronto) { iniciar(); return; }
    carregar().catch(e => { if (!ehRede(e)) console.warn('conta', e); });
  }
  window.addEventListener('online', () => { if (!conta.pronto && !el('auEspera').hidden) iniciar(); });
  el('auTentar').onclick = iniciar;
})();
