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

  async imagens() {
    manifesto.titulo = 'Imagens de satélite e NDVI';
    manifesto.subtitulo = 'Veja o vigor do pasto em cada parte da fazenda';
    await preparar();
    novoPasso('Na aba Imagens, o AgroSat busca as fotos do satélite Sentinel-2, que passa sobre a fazenda a cada cinco dias, com dez metros de detalhe.', 'Aba Imagens: satélite Sentinel-2, 10 m');
    await rolarAte('#tabs', 'center'); await destacar('#tabs button[data-tab="imagens"]'); await quadro(1.5); await limpar();
    novoPasso('Escolha o período e o máximo de nuvens. Depois toque em Buscar imagens.', 'Escolha o período e toque em "Buscar imagens"');
    await rolarAte('#dFrom', 'center'); await destacar('#dFrom'); await quadro(1); await destacar('#btnSearch'); await quadro(1);
    await clicar('#btnSearch');
    novoPasso('O app lista as imagens sem nuvem e já abre a mais recente.', 'Buscando as imagens… (acelerado)');
    await esperar(() => !!(S.scenes && S.scenes.length && S.result), 180);
    novoPasso('Cada imagem da lista mostra a data e quanto da fazenda estava coberto de nuvem. Toque em uma para abrir.', 'A lista mostra data e nuvens de cada imagem');
    await rolarAte('#scenes'); await destacar('#scenes .scene'); await quadro(2); await limpar();
    novoPasso('No mapa, o NDVI pinta a fazenda: verde escuro é pasto vigoroso, amarelo é vigor médio e vermelho é pouca folha verde, como solo exposto ou pasto rapado.', 'NDVI: verde = vigor alto · vermelho = pouca folha');
    await p.evaluate(() => window.scrollTo(0, 0)); await quadro(3);
    novoPasso('Logo abaixo aparecem os números: a média da fazenda e quanto da área está em cada faixa de vigor.', 'Números da imagem: média e área por faixa');
    await rolarAte('#stats'); await quadro(2.5);
    novoPasso('Nos botões sobre o mapa você troca a camada: Real mostra a foto colorida, e Atenção marca só as áreas que merecem visita.', 'Troque a camada: Real · NDVI · Atenção');
    await p.evaluate(() => window.scrollTo(0, 0));
    await destacar('#layerSeg button[data-layer="rgb"]'); await clicar('#layerSeg button[data-layer="rgb"]'); await p.waitForTimeout(2500); await quadro(2);
    await destacar('#layerSeg button[data-layer="zonas"]'); await clicar('#layerSeg button[data-layer="zonas"]'); await p.waitForTimeout(2500); await quadro(2.5); await limpar();
    novoPasso('Lembre: o NDVI mede o verde da planta, não a quantidade de capim em quilos. Use para achar onde olhar primeiro e confirme no campo.', 'NDVI mostra onde olhar; confirme no campo');
    await quadro(2);
  },

  async relatorio() {
    manifesto.titulo = 'Relatório completo';
    manifesto.subtitulo = 'Todas as consultas da fazenda em um PDF profissional';
    await preparar();
    novoPasso('O relatório completo junta tudo o que o AgroSat sabe sobre a fazenda em um documento só. Toque em Relatório completo.', 'Toque em "Relatório completo"');
    await rolarAte('#btnFS', 'center'); await destacar('#btnFS'); await quadro(1.5);
    await clicar('#btnFS');
    novoPasso('O app consulta mais de vinte bases públicas e imagens de satélite. Leva de dois a quatro minutos; a porcentagem mostra o andamento.', 'Montando o relatório… (acelerado)');
    await esperar(() => { const o = document.getElementById('docOverlay'), f = document.getElementById('docFrame'); return !!(o && !o.hidden && f && (f.srcdoc || '').length > 20000); }, 600);
    const fr = await (await p.$('#docFrame'))?.contentFrame();
    const rolarDoc = async (ate, nq) => { const ini = await fr.evaluate(() => scrollY); for (let i = 1; i <= nq; i++) { const t = i / nq, e = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; await fr.evaluate(y => scrollTo(0, y), ini + (ate - ini) * e); await quadro(1 / 30); } };
    novoPasso('Na capa ficam o nome, a área, o município e o mapa da fazenda.', 'Capa com mapa e dados da fazenda');
    await quadro(3);
    if (fr) {
      const H = await fr.evaluate(() => document.body.scrollHeight);
      novoPasso('Depois vem o sumário de conformidade: cada tema com a cor verde, amarela ou vermelha, para ver tudo de uma vez.', 'Sumário: todos os temas com cores');
      await rolarDoc(H * 0.12, 30); await quadro(3);
      novoPasso('Em seguida, as páginas de cada tema: CAR, SIGEF, embargos, desmatamento, aviso de crédito rural, uso do solo, pastagem, relevo, clima e infraestrutura, com mapas e tabelas.', 'Uma página para cada tema, com mapa');
      for (const f of [0.25, 0.4, 0.55, 0.7, 0.85]) { await rolarDoc(H * f, 24); await quadro(1.6); }
    }
    novoPasso('No topo ficam os botões para salvar em PDF ou compartilhar direto no WhatsApp com o cliente.', 'Salve em PDF ou compartilhe no WhatsApp');
    if (fr) await rolarDoc(0, 30);
    await destacar('#docPrint'); await quadro(3); await limpar();
  },

  async uso() {
    manifesto.titulo = 'Cobertura e vigor do pasto';
    manifesto.subtitulo = 'Pasto formado, degradado, juquira e a tendência dos últimos anos';
    await preparar();
    novoPasso('Na aba Uso do solo, o AgroSat separa a fazenda em mata, pasto formado, pasto degradado, juquira e solo exposto, olhando a vegetação nas águas e na seca.', 'Aba Uso do solo: o que tem em cada parte');
    await rolarAte('#tabs', 'center'); await clicar('#tabs button[data-tab="uso"]'); await quadro(0.6);
    await rolarAte('#cobBtn', 'center'); await destacar('#cobBtn'); await quadro(1.5);
    await clicar('#cobBtn');
    novoPasso('Ele analisa dezenas de imagens do último ano. Leva de um a dois minutos.', 'Classificando a cobertura… (acelerado)');
    await esperar(() => !document.getElementById('cobRes').hidden && !document.getElementById('cobBtn').disabled, 300);
    novoPasso('O mapa pinta cada classe e o quadro mostra quantos hectares tem de cada uma, inclusive por piquete se a fazenda estiver dividida.', 'Hectares de cada classe, no mapa e na tabela');
    await p.evaluate(() => window.scrollTo(0, 0)); await quadro(2.5); await rolarAte('#cobRes'); await quadro(3);
    novoPasso('Mais abaixo, a tendência do vigor compara o pico de verde das águas de cada ano e mostra onde o pasto vem perdendo força.', 'Tendência do vigor ano a ano');
    await rolarAte('#tdvBtn', 'center'); await destacar('#tdvBtn'); await quadro(1.5);
    await clicar('#tdvBtn');
    novoPasso('São analisados seis anos de imagens.', 'Calculando a tendência… (acelerado)');
    await esperar(() => !document.getElementById('tdvRes').hidden && !document.getElementById('tdvBtn').disabled, 420);
    novoPasso('Vermelho é vigor caindo, amarelo estável e verde subindo. O gráfico traz a chuva de cada ano, para separar seca de problema de manejo. É um alerta para orientar a visita, não um laudo.', 'Vermelho caindo · amarelo estável · verde subindo');
    await p.evaluate(() => window.scrollTo(0, 0)); await quadro(2.5); await rolarAte('#tdvRes'); await quadro(3);
    await p.evaluate(() => window.scrollBy(0, 380)); await quadro(2.5);
  },

  async clima() {
    manifesto.titulo = 'Clima da fazenda';
    manifesto.subtitulo = 'Chuva, temperatura, balanço hídrico e previsão';
    await preparar();
    novoPasso('Na aba Clima você vê a chuva e a temperatura no centro da fazenda, do período que escolher.', 'Aba Clima: chuva e temperatura da fazenda');
    await rolarAte('#tabs', 'center'); await clicar('#tabs button[data-tab="clima"]'); await quadro(0.6);
    await rolarAte('#clPer', 'center'); await destacar('#clPer'); await quadro(1.5); await destacar('#clBtn'); await quadro(1);
    await clicar('#clBtn');
    await esperar(() => (document.getElementById('clResumo').innerText || '').length > 40, 120);
    novoPasso('O resumo mostra a chuva acumulada, os dias sem chuva, as temperaturas médias, a evapotranspiração e o balanço hídrico: chuva menos o que o capim consome.', 'Chuva, ETo e balanço hídrico');
    await rolarAte('#clResumo'); await quadro(3.5);
    novoPasso('O gráfico mostra a chuva de cada dia, o acumulado e a linha do balanço hídrico. Quando ela desce, está faltando água para o pasto.', 'Gráfico: chuva e balanço hídrico');
    await rolarAte('#clChart1', 'center'); await quadro(3);
    novoPasso('Mais abaixo, a soma térmica e a previsão dos próximos dias, para planejar adubação, plantio e manejo.', 'Soma térmica e previsão');
    await rolarAte('#clChart2', 'center'); await quadro(2); await rolarAte('#clPrev'); await quadro(2.5);
  },
};

try { await ROTEIROS[ROTEIRO](); }
catch (e) { console.log('roteiro parou:', e.message); manifesto.erro = e.message; }
await b.close();
fs.writeFileSync(`${DIR}/manifesto.json`, JSON.stringify(manifesto, null, 1));
console.log(`${manifesto.passos.length} passos, ${n} quadros`);
