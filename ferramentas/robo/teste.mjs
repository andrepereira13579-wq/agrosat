// Robô de teste do AgroSat: abre o site publicado como um usuário de celular e usa as funções principais
// com dados reais (bases públicas e satélite). Gera um resumo e sai com erro se algo quebrou de verdade.
// Uso: node ferramentas/robo/teste.mjs [url]   (padrão: site principal)
import { chromium, devices } from 'playwright';
import fs from 'node:fs';

const URL_APP = process.argv[2] || 'https://andrepereira13579-wq.github.io/agrosat/';
const SAIDA = 'robo-saida'; fs.mkdirSync(SAIDA, { recursive: true });
// Fazenda de teste genérica (~50 ha perto de Santa Luzia-MA). Não é de cliente.
const FAZENDA = { id: 'robo', name: 'Fazenda de teste do robô', uf: 'MA', divs: [], polys: [[[[-45.700, -4.070], [-45.6935, -4.070], [-45.6935, -4.0635], [-45.700, -4.0635], [-45.700, -4.070]]]] };
// Bases que costumam recusar servidores fora do Brasil: falha nelas vira aviso, não erro do app.
const BLOQUEIAM_EXTERIOR = /aneel|ibge|sicar|car\b|incra|sigef|embargo|ibama|credito|sicor|bcb|entorno|gd|apt/i;

// Mensagens de serviço externo fora do ar (não é defeito do app): viram aviso.
const EXTERNO = /não respondeu|não consegui consultar|sem dados do|indispon|fora do ar|suspend|failed to fetch|limite|recusou|sem resposta|HTTP (403|429|5\d\d)|respondeu (403|429|5\d\d)|timeout|network/i;

const res = { inicio: new Date().toISOString(), url: URL_APP, etapas: [], errosJS: [] };
const etapa = (nome, ok, detalhe, tipo) => { if (!ok && tipo !== 'aviso' && EXTERNO.test(String(detalhe || ''))) tipo = 'aviso'; res.etapas.push({ nome, ok, tipo: tipo || (ok ? 'ok' : 'falha'), detalhe }); console.log(`${ok ? '✅' : tipo === 'aviso' ? '⚠️' : '❌'} ${nome}: ${detalhe || ''}`); };

const b = await chromium.launch();
const ctx = await b.newContext({ ...devices['iPhone 13'], locale: 'pt-BR', timezoneId: 'America/Fortaleza' });
const p = await ctx.newPage();
p.on('pageerror', e => res.errosJS.push(e.message));
let abas = 0; ctx.on('page', () => abas++);
const tempo = async (nome, ms, fn) => { const t0 = Date.now(); try { const v = await Promise.race([fn(), new Promise((_, r) => setTimeout(() => r(new Error(`passou de ${ms / 60000} min`)), ms))]); return { v, s: Math.round((Date.now() - t0) / 1000) }; } catch (e) { return { erro: e.message, s: Math.round((Date.now() - t0) / 1000) }; } };

try {
  // 1. Abrir o site
  const r0 = await tempo('abrir', 60000, async () => { const r = await p.goto(URL_APP, { waitUntil: 'load' }); await p.waitForTimeout(4000); return r.status(); });
  etapa('Abrir o site', !r0.erro && r0.v === 200, r0.erro || `HTTP ${r0.v}, ${r0.s} s`);
  const versao = await p.evaluate(() => (document.querySelector('.foot')?.textContent.match(/versão (\d+)/) || [])[1] || '?');
  res.versao = versao;
  const temLogin = await p.evaluate(() => !!document.getElementById('authGate'));
  etapa('Tela de login presente', temLogin, temLogin ? 'aparece para quem não entrou' : 'não encontrada', temLogin ? 'ok' : 'aviso');
  await p.screenshot({ path: `${SAIDA}/1-abertura.png` });

  // cadastra a fazenda de teste (o robô não usa conta; as consultas públicas não dependem de login)
  await p.evaluate(F => { S.farms.push({ ...F, area: turf.area(farmFeature(F)) / 1e4 }); S.farmId = F.id; }, FAZENDA);

  // 2. Imagens de satélite
  const r1 = await tempo('imagens', 180000, () => p.evaluate(async () => { await doSearch(); for (let i = 0; i < 60 && !(S.scenes && S.scenes.length && S.result); i++) await new Promise(r => setTimeout(r, 1000)); return { cenas: (S.scenes || []).length, ndvi: !!S.result }; }));
  etapa('Buscar imagens Sentinel-2 e calcular NDVI', !r1.erro && r1.v.cenas > 0 && r1.v.ndvi, r1.erro || `${r1.v.cenas} imagens, NDVI ${r1.v.ndvi ? 'calculado' : 'NÃO calculado'} (${r1.s} s)`);

  // 3. Situação da fazenda
  const r2 = await tempo('situacao', 300000, () => p.evaluate(async () => {
    document.getElementById('btnDiag').click();
    await new Promise(r => setTimeout(r, 1500));
    for (let i = 0; i < 280 && document.getElementById('btnDiag').disabled; i++) await new Promise(r => setTimeout(r, 1000));
    return Object.entries(S.diag.itens).map(([k, it]) => ({ k, titulo: it.titulo, nivel: it.nivel, resumo: String(it.resumo || '').replace(/<[^>]+>/g, '').slice(0, 160) }));
  }));
  if (r2.erro) etapa('Situação da fazenda', false, r2.erro);
  else for (const it of r2.v) {
    const falhou = it.nivel === 'erro';
    etapa(`Situação · ${it.titulo}`, !falhou, it.resumo, falhou ? (BLOQUEIAM_EXTERIOR.test(it.k) ? 'aviso' : 'falha') : 'ok');
  }
  await p.screenshot({ path: `${SAIDA}/2-situacao.png`, fullPage: false });

  // 4. Relatório completo (no celular deve abrir dentro do app, sem aba nova)
  const abasAntes = abas;
  const r3 = await tempo('relatorio', 1200000, () => p.evaluate(async () => {
    await gerarFarmScan();
    const ov = document.getElementById('docOverlay'), doc = document.getElementById('docFrame')?.srcdoc || '';
    const D = S.farmScan && S.farmScan.D;
    return { aberto: !!(ov && !ov.hidden && doc.length > 20000), tamanho: doc.length, erros: D ? D.E : null, paginas: (doc.match(/class="pg/g) || []).length };
  }));
  if (r3.erro) etapa('Relatório completo', false, r3.erro);
  else {
    etapa('Relatório completo', r3.v.aberto && abas === abasAntes, `${r3.v.paginas} páginas, ${Math.round(r3.v.tamanho / 1024)} KB, ${r3.s} s${abas > abasAntes ? ', ABRIU ABA NOVA no celular' : ''}`);
    for (const [k, msg] of Object.entries(r3.v.erros || {})) etapa(`Relatório · ${k}`, false, msg, BLOQUEIAM_EXTERIOR.test(k) ? 'aviso' : 'falha');
  }

  // 5. Tendência do vigor (5 anos)
  const r4 = await tempo('tendencia', 600000, () => p.evaluate(async () => { const m = await calcularTendencia(farm(), 5); return { anos: m.anos.length, caindo: m.classes[0].pct, medias: m.medias.map(v => +v.ndvi.toFixed(2)) }; }));
  etapa('Tendência do vigor', !r4.erro, r4.erro || `${r4.v.anos} anos, picos ${r4.v.medias.join(' / ')}, ${r4.v.caindo.toFixed(0)}% caindo (${r4.s} s)`);

  // 6. Clima com balanço hídrico
  const r5 = await tempo('clima', 120000, () => p.evaluate(async () => { await atualizarClima(); return { et0: CL.dados && CL.dados.temEt, txt: document.getElementById('clResumo').innerText.slice(0, 120) }; }));
  etapa('Clima e balanço hídrico', !r5.erro && r5.v.et0, r5.erro || (r5.v.et0 ? 'ETo e balanço calculados' : 'sem ETo: ' + r5.v.txt));

  // 7. Painel de licenças abre
  const pa = await ctx.newPage(); pa.on('pageerror', e => res.errosJS.push('admin: ' + e.message));
  const r6 = await tempo('admin', 60000, async () => { await pa.goto(new URL('admin.html', URL_APP).href); await pa.waitForTimeout(3000); return await pa.evaluate(() => !!document.querySelector('input[type=password]')); });
  etapa('Painel de licenças abre (tela de login)', !r6.erro && r6.v, r6.erro || (r6.v ? 'ok' : 'sem campo de senha'));
} catch (e) { etapa('Robô', false, 'parou: ' + e.message); }

if (res.errosJS.length) etapa('Erros de código no navegador', false, [...new Set(res.errosJS)].slice(0, 8).join(' | '));
await b.close();

res.fim = new Date().toISOString();
res.falhas = res.etapas.filter(e => e.tipo === 'falha').length;
res.avisos = res.etapas.filter(e => e.tipo === 'aviso').length;
const ic = { ok: '✅', aviso: '⚠️', falha: '❌' };
const md = `## Robô de teste do AgroSat · ${new Date(res.inicio).toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' })}\n\n` +
  `Site: ${URL_APP} · versão ${res.versao || '?'} · **${res.falhas} falha(s)**, ${res.avisos} aviso(s)\n\n` +
  `| | Etapa | Detalhe |\n|---|---|---|\n` + res.etapas.map(e => `| ${ic[e.tipo]} | ${e.nome} | ${String(e.detalhe || '').replace(/\|/g, '/').replace(/\n/g, ' ')} |`).join('\n') +
  `\n\n⚠️ = serviço externo fora do ar ou base que bloqueia servidores fora do Brasil (o robô roda nos EUA). Não é defeito do app; no celular do usuário pode funcionar normalmente. ❌ = defeito do app, precisa de correção.\n`;
fs.writeFileSync(`${SAIDA}/resumo.md`, md);
fs.writeFileSync(`${SAIDA}/resultado.json`, JSON.stringify(res, null, 1));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(`\n${res.falhas} falha(s), ${res.avisos} aviso(s)`);
process.exit(res.falhas ? 1 : 0);
