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

async function quadro(dur = 0.4, sel) {
  const f = `q/${String(++n).padStart(4, '0')}.jpg`;
  let clip;
  if (sel) clip = await p.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 8), width: Math.min(innerWidth, r.width + 16), height: r.height + 16 }; }, sel);
  await p.screenshot({ path: `${DIR}/${f}`, type: 'jpeg', quality: 92, ...(clip ? { clip } : {}) });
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

  async cadastro() {
    manifesto.titulo = 'Cadastrar a fazenda';
    manifesto.subtitulo = 'Pela localização, pelo código do CAR, tocando no mapa ou por arquivo';
    await p.goto(URL_APP, { waitUntil: 'load' }); await p.waitForTimeout(4000);
    await p.addStyleTag({ content: '#authGate,.authgate,.licaviso{display:none!important} body.semconta .layout,body.semconta header.top{visibility:visible!important}' });
    await p.waitForTimeout(2000);
    const digitar = async (sel, texto) => { await p.click(sel); for (let i = 0; i < texto.length; i += 3) { await p.fill(sel, texto.slice(0, i + 3)); await quadro(0.08); } };
    novoPasso('Ao abrir o AgroSat pela primeira vez, ele pede para cadastrar uma fazenda. O jeito mais rápido é pela localização.', 'Tela inicial: cadastre a primeira fazenda');
    await p.evaluate(() => window.scrollTo(0, 0)); await quadro(2); await rolarAte('#emptyState'); await quadro(1.5);
    novoPasso('Cole as coordenadas, o link do Google Maps ou a localização que o produtor mandou no WhatsApp. Também dá para usar o GPS do celular, estando na fazenda.', 'Cole a localização (coordenadas, Maps ou WhatsApp)');
    await rolarAte('.locbox', 'center'); await destacar('.locbox'); await quadro(1.2); await limpar();
    await digitar('#locInput2', '-4.0668, -45.6966'); await quadro(0.8);
    novoPasso('Toque em Buscar. O app procura no CAR qual imóvel tem aquele ponto e já usa o perímetro oficial dele.', 'Toque em "Buscar": o app acha o imóvel no CAR');
    await destacar('#locGo2'); await quadro(1); await clicar('#locGo2');
    await esperar(() => !!(S.farms.length || !document.getElementById('pickModal').hidden), 90);
    if (await p.evaluate(() => !document.getElementById('pickModal').hidden)) {
      novoPasso('Quando mais de um CAR passa pelo ponto, o app mostra a lista para você escolher o imóvel certo.', 'Mais de um CAR no ponto? Escolha o certo');
      await destacar('#pickList .pick'); await quadro(2.5); await clicar('#pickList .pick');
    }
    await p.waitForTimeout(3000);
    novoPasso('Pronto: a fazenda está cadastrada, com o contorno e a área do CAR. Em seguida o app já busca as imagens e verifica a situação do imóvel.', 'Fazenda cadastrada com o perímetro do CAR');
    await p.evaluate(() => window.scrollTo(0, 0)); await quadro(2.5);
    await rolarAte('#farmPanel'); await quadro(2);
    novoPasso('Também dá para cadastrar pelo botão mais Fazenda, no alto da tela.', 'Ou toque em "+ Fazenda"');
    await p.evaluate(() => window.scrollTo(0, 0)); await destacar('#btnAddFarm'); await quadro(1.5); await clicar('#btnAddFarm'); await p.waitForTimeout(600);
    novoPasso('Dê um nome para a fazenda e, se quiser, o nome do cliente.', 'Nome da fazenda e do cliente');
    await digitar('#fmName', 'Fazenda Boa Vista'); await digitar('#fmOwner', 'João da Silva'); await quadro(0.8);
    novoPasso('Depois escolha como trazer o contorno. Pelo código do CAR, que vem no recibo do cadastro ambiental.', 'Opção 1: código do CAR');
    await destacar('#fmMode button[data-m="car"]'); await quadro(1); await limpar(); await destacar('#fmCar'); await quadro(2); await limpar();
    novoPasso('Tocando no mapa em cima da fazenda: o app acha o CAR daquele ponto.', 'Opção 2: tocar no mapa');
    await clicar('#fmMode button[data-m="pino"]'); await destacar('#fmMode button[data-m="pino"]'); await quadro(2.5); await limpar();
    novoPasso('Ou enviando o arquivo do perímetro: KML do Google Earth, KMZ, GeoJSON ou shapefile em zip. Se o arquivo tiver piquetes, eles viram divisões da fazenda.', 'Opção 3: arquivo KML, KMZ, GeoJSON ou SHP');
    await clicar('#fmMode button[data-m="arq"]'); await destacar('#fmMode button[data-m="arq"]'); await quadro(3); await limpar();
    novoPasso('Depois é só tocar em Salvar. Cada fazenda fica guardada no app, e você troca entre elas na lista do alto da tela.', 'Toque em "Salvar"');
    await destacar('#fmSave'); await quadro(2.5); await limpar();
    await p.evaluate(() => { document.getElementById('farmModal').hidden = true; window.scrollTo(0, 0); });
    await destacar('#farmSelect'); await quadro(2.5); await limpar();
  },

  // telas para vídeo curto de redes sociais (sem narração; legenda grande; o André grava o começo e o fim)
  async viral() {
    manifesto.titulo = 'Crédito rural';
    manifesto.estilo = 'viral';
    manifesto.gancho = 'Seu crédito rural pode ser negado em 2027 e você nem sabe';
    manifesto.cta = 'Mande a localização da sua fazenda no meu WhatsApp';
    await p.goto(URL_APP, { waitUntil: 'load' }); await p.waitForTimeout(4000);
    await p.addStyleTag({ content: '#authGate,.authgate,.licaviso,#toast{display:none!important} body.semconta .layout,body.semconta header.top{visibility:visible!important}' });
    await p.waitForTimeout(1500);
    novoPasso('Cola a localização da fazenda.', 'Cole a localização da fazenda');
    await rolarAte('.locbox', 'center'); await destacar('.locbox'); await quadro(0.4); await limpar();
    await p.click('#locInput2'); const t = '-4.0668, -45.6966'; for (let i = 0; i < t.length; i += 4) { await p.fill('#locInput2', t.slice(0, i + 4)); await quadro(0.06); }
    await clicar('#locGo2');
    novoPasso('O AgroSat acha o imóvel no CAR.', 'O app acha o imóvel no CAR');
    await esperar(() => !!(S.farms.length || !document.getElementById('pickModal').hidden), 90);
    if (await p.evaluate(() => !document.getElementById('pickModal').hidden)) { await quadro(0.5); await clicar('#pickList .pick'); }
    await p.waitForTimeout(3500); await p.evaluate(() => window.scrollTo(0, 0)); await quadro(1.6);
    novoPasso('E confere CAR, embargos e desmatamento.', 'Checando CAR, embargos e PRODES');
    for (let i = 0; i < 160; i++) { if (await p.evaluate(() => !!document.getElementById('d-aviso') && !document.getElementById('btnDiag').disabled)) break; if (i % 2 === 0) await quadro(0.15); await p.waitForTimeout(750); }
    await p.waitForTimeout(800);
    novoPasso('Verde está certo. Amarelo, atenção. Vermelho, problema.', 'Verde ✓ · amarelo atenção · vermelho problema');
    await rolarAte('#diagBox'); await quadro(0.8);
    for (const k of ['sigef', 'emb', 'prodes']) { await rolarAte('#d-' + k); await quadro(0.35); }
    novoPasso('Desmatamento depois de 2019? O banco vai ver. Melhor você ver antes.', 'Desmatamento depois de 2019? O banco vai ver');
    await rolarAte('#d-aviso', 'center'); await destacar('#d-aviso'); await quadro(1); await limpar();
    await quadro(3, '#d-aviso');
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
