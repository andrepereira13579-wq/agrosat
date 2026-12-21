// Robô de vídeos tutoriais do AgroSat: usa o site publicado numa tela de celular, com dados reais,
// e grava quadros (JPEG) de cada passo com a fala que vai narrar aquele passo. Depois montar.py
// junta tudo em vídeo vertical 1080x1920 com narração e legendas.
// Uso: node tutorial.mjs <roteiro> [url]     roteiros: situacao
import { chromium, devices } from 'playwright';
import fs from 'node:fs';

const ROTEIRO = process.argv[2] || 'situacao';
const URL_APP = process.argv[3] || 'https://andrepereira13579-wq.github.io/agrosat/';
const DIR = `videos-saida/${ROTEIRO}`; fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(`${DIR}/q`, { recursive: true });
// Fazenda de demonstração (~55 ha perto de Santa Luzia-MA). Não é de cliente.
const FAZENDA = { id: 'demo', name: 'Fazenda Demonstração', uf: 'MA', divs: [], polys: [[[[-45.700, -4.070], [-45.6932, -4.070], [-45.6932, -4.0635], [-45.700, -4.0635], [-45.700, -4.070]]]] };

const manifesto = { roteiro: ROTEIRO, passos: [] };
let n = 0, passo = null;
const b = await chromium.launch();
const ctx = await b.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 2, locale: 'pt-BR', timezoneId: 'America/Fortaleza' });
const p = await ctx.newPage();
p.on('pageerror', e => console.log('erro na página:', e.message));

async function quadro(dur = 0.4) {
  const f = `q/${String(++n).padStart(4, '0')}.jpg`;
  await p.screenshot({ path: `${DIR}/${f}`, type: 'jpeg', quality: 92 });
  passo.quadros.push({ f, dur });
}
function novoPasso(fala, legenda) { passo = { fala, legenda: legenda || fala, quadros: [] }; manifesto.passos.push(passo); }
// destaque amarelo em volta de um elemento (some com limpar())
async function destacar(sel) {
  await p.evaluate(s => {
    const el = typeof s === 'string' ? document.querySelector(s) : s; if (!el) return;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); let d = document.getElementById('__dest');
    if (!d) { d = document.createElement('div'); d.id = '__dest'; document.body.appendChild(d); }
    Object.assign(d.style, { position: 'fixed', left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px', border: '4px solid #ffd54a', borderRadius: '12px', boxShadow: '0 0 0 6px rgba(255,213,74,.35)', zIndex: 99999, pointerEvents: 'none' });
  }, sel);
  await p.waitForTimeout(250);
}
async function toque(sel) {
  await p.evaluate(s => {
    const el = document.querySelector(s); const r = el.getBoundingClientRect(); const t = document.createElement('div'); t.id = '__toque';
    Object.assign(t.style, { position: 'fixed', left: r.left + r.width / 2 - 22 + 'px', top: r.top + r.height / 2 - 22 + 'px', width: '44px', height: '44px', borderRadius: '50%', background: 'rgba(255,255,255,.55)', border: '3px solid #fff', zIndex: 100000, pointerEvents: 'none' });
    document.body.appendChild(t);
  }, sel);
}
async function limpar() { await p.evaluate(() => { document.getElementById('__dest')?.remove(); document.getElementById('__toque')?.remove(); }); }
async function clicar(sel) { await toque(sel); await quadro(0.5); await p.evaluate(s => document.querySelector(s).click(), sel); await limpar(); }
// enquanto o app carrega: um quadro a cada 1,5 s, mostrado rápido (acelerado)
async function esperar(cond, maxS = 300) {
  for (let i = 0; i < maxS / 1.5; i++) { if (await p.evaluate(cond)) break; await quadro(0.35); await p.waitForTimeout(1500); }
  await p.waitForTimeout(800);
}
// rolagem suave até o elemento, gravando quadros no caminho
async function rolarAte(sel, bloco = 'start') {
  const alvo = await p.evaluate(([s, bl]) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return Math.max(0, window.scrollY + r.top - (bl === 'start' ? 70 : innerHeight / 2 - r.height / 2)); }, [sel, bloco]);
  if (alvo == null) return;
  const ini = await p.evaluate(() => window.scrollY), passos = Math.max(6, Math.min(24, Math.round(Math.abs(alvo - ini) / 40)));
  for (let i = 1; i <= passos; i++) { const t = i / passos, e = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; await p.evaluate(y => window.scrollTo(0, y), ini + (alvo - ini) * e); await quadro(1 / 30); }
}

async function preparar() {
  await p.goto(URL_APP, { waitUntil: 'load' }); await p.waitForTimeout(4000);
  await p.addStyleTag({ content: '#authGate,.authgate,#toast,.licaviso{display:none!important} body.semconta .layout,body.semconta header.top{visibility:visible!important}' });
  await p.evaluate(F => { S.farms = S.farms.filter(f => f.id !== F.id); S.farms.push({ ...F, area: turf.area(farmFeature(F)) / 1e4 }); saveFarms(); selectFarm(F.id); }, FAZENDA);
  await p.waitForTimeout(5000);   // mapa e satélite de fundo carregando
}

const ROTEIROS = {
  async situacao() {
    manifesto.titulo = 'Situação da fazenda';
    manifesto.subtitulo = 'CAR, embargos, PRODES e aviso de crédito rural em um toque';
    await preparar();
    novoPasso('Com a fazenda cadastrada, o contorno dela aparece no mapa. Agora vamos ver a situação ambiental e fundiária do imóvel.', 'A fazenda cadastrada aparece no mapa');
    await p.evaluate(() => window.scrollTo(0, 0)); await quadro(1);
    novoPasso('Desça até as abas e toque em Situação.', 'Toque na aba Situação');
    await rolarAte('#tabs', 'center'); await destacar('#tabs button[data-tab="situacao"]'); await quadro(1);
    await clicar('#tabs button[data-tab="situacao"]'); await quadro(0.6);
    novoPasso('Toque em Verificar situação da fazenda. O AgroSat consulta, na hora, o CAR, o SIGEF do INCRA, os embargos do IBAMA, o desmatamento do PRODES, áreas protegidas, focos de queimada e crédito rural.', 'Toque em "Verificar situação da fazenda"');
    await destacar('#btnDiag'); await quadro(1.2);
    await clicar('#btnDiag');
    novoPasso('As consultas rodam ao mesmo tempo. Em geral leva menos de um minuto.', 'Consultando as bases públicas… (acelerado)');
    await esperar(() => document.getElementById('btnDiag').disabled === false && !!document.getElementById('d-aviso'), 240);
    await limpar();
    novoPasso('Cada item ganha uma cor. Verde: tudo certo. Amarelo: ponto de atenção. Vermelho: problema que precisa ser resolvido. Cinza: a base não respondeu.', 'Verde ok · amarelo atenção · vermelho problema');
    await rolarAte('#diagBox'); await quadro(2);
    for (const k of ['car', 'sigef', 'emb']) { await rolarAte('#d-' + k); await quadro(1.2); }
    novoPasso('No PRODES aparece o desmatamento mapeado pelo INPE dentro da área, separando o que é antigo do que é recente.', 'PRODES: desmatamento dentro da área');
    await rolarAte('#d-prodes'); await destacar('#d-prodes'); await quadro(1.5); await limpar();
    novoPasso('Logo abaixo vem o aviso de crédito rural. Ele cruza o desmatamento depois de julho de 2019 com o tamanho do imóvel e mostra a partir de quando os bancos passam a checar a fazenda.', 'Aviso de crédito rural (regra do CMN)');
    await rolarAte('#d-aviso'); await destacar('#d-aviso'); await quadro(2); await limpar();
    novoPasso('Toque em Detalhes em qualquer item para ver a tabela completa. O que foi encontrado também aparece desenhado no mapa.', 'Toque em "Detalhes" para ver tudo');
    const temDet = await p.evaluate(() => { const d = document.querySelector('#d-prodes details') || document.querySelector('#diagBox details'); if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); } return !!d; });
    await quadro(2);
    for (const k of ['prot', 'fogo', 'credito']) { await rolarAte('#d-' + k); await quadro(1); }
    novoPasso('Pronto. Com isso você já sabe se a fazenda tem pendência antes de visitar, comprar, arrendar ou pedir crédito. Para levar tudo em PDF, use o Relatório completo.', 'Pronto! Para PDF, use o Relatório completo');
    await p.evaluate(() => window.scrollTo(0, 0)); await rolarAte('#btnFS', 'center'); await destacar('#btnFS'); await quadro(2); await limpar();
    void temDet;
  },
};

try { await ROTEIROS[ROTEIRO](); }
catch (e) { console.log('roteiro parou:', e.message); manifesto.erro = e.message; }
await b.close();
fs.writeFileSync(`${DIR}/manifesto.json`, JSON.stringify(manifesto, null, 1));
console.log(`${manifesto.passos.length} passos, ${n} quadros`);
