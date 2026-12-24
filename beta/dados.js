/* AgroSat — consultas às bases públicas (CAR, SIGEF, IBAMA, PRODES, INPE Queimadas, clima)
   e relatório. Usa o servidor-ponte (Cloudflare Worker) para as bases do governo. */
'use strict';

const UFS = ['AC','AL','AM','AP','BA','CE','DF','ES','GO','MA','MG','MS','MT','PA','PB','PE','PI','PR','RJ','RN','RO','RR','RS','SC','SE','SP','TO'];
const CONF = {
  get proxy() { return (store('agrosat.proxy') || window.AGROSAT_PROXY || '').replace(/\/+$/, ''); },
  get consultor() { return store('agrosat.consultor') || window.AGROSAT_CONSULTOR || {}; },
  raioKm: 5,        // entorno analisado para embargos e focos
  diasFocos: 10,
};
const STATUS_CAR = { AT: 'Ativo', PE: 'Pendente', SU: 'Suspenso', CA: 'Cancelado' };

// ---------- Acesso às bases ----------
function precisaPonte() {
  if (!CONF.proxy) throw new Error('Configure o endereço do servidor-ponte (⚙ Configurações).');
}
const viaPonte = url => `${CONF.proxy}/?url=${encodeURIComponent(url)}`;

// Tenta direto do navegador; se a base recusar (CORS), passa pelo servidor-ponte.
const diretoBloqueado = new Set();
async function buscarTexto(url) {
  const host = new URL(url).hostname;
  if (!diretoBloqueado.has(host)) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 25000);
      const r = await fetch(url, { signal: ctl.signal }); clearTimeout(t);
      if (r.ok) return await r.text();
      if (r.status >= 500 && !CONF.proxy) throw new Error(`a base respondeu ${r.status} (fora do ar?)`);
    } catch (e) { if (/fora do ar/.test(e.message)) throw e; diretoBloqueado.add(host); }
  }
  if (!CONF.proxy) throw new Error('esta base não aceita consulta direta do navegador. Configure o servidor-ponte em ⚙ Configurações.');
  // servidor do órgão sobrecarregado (502/503/504): espera e tenta de novo antes de desistir
  let r, alvo = url;
  for (let i = 0; i < 3; i++) {
    r = await fetch(viaPonte(alvo));
    // 525: o Cloudflare não fecha a conexão segura com o órgão (ex.: ANEEL/SIGEL); a ponte busca em http
    if (r.status === 525 && alvo.startsWith('https://')) { alvo = 'http://' + alvo.slice(8); i--; continue; }
    if (r.ok || ![502, 503, 504].includes(r.status) || i === 2) break;
    await new Promise(res => setTimeout(res, [4000, 10000][i]));
  }
  if (!r.ok) {
    let det = ''; try { det = (await r.text()).slice(0, 200); } catch (e) { }
    if (/não permitido/.test(det)) throw new Error(`a ponte ainda não libera ${host} (cole a versão nova da ponte no Cloudflare)`);
    throw new Error(`base respondeu ${r.status}${r.status === 403 ? ' (o órgão recusou a consulta)' : [502, 503, 504].includes(r.status) ? ' (servidor do órgão fora do ar ou sobrecarregado; tentei 3 vezes — gere de novo mais tarde)' : r.status >= 520 && r.status <= 530 ? ' (o servidor do órgão está fora do ar ou recusou a conexão; tente mais tarde)' : ''}`);
  }
  return r.text();
}
async function getGeo(url) {
  const txt = await buscarTexto(url);
  let fc;
  const t = txt.trim();
  if (t.startsWith('{')) fc = JSON.parse(t);
  else if (t.startsWith('<')) {
    if (/ServiceException|ExceptionReport/i.test(t)) throw new Error('a base recusou a consulta');
    fc = gmlToGeoJSON(t);
  } else throw new Error('resposta inesperada da base');
  fc.features = (fc.features || []).filter(f => f && f.geometry);
  fc.features.forEach(fixAxis);
  return fc;
}
// Alguns servidores devolvem latitude/longitude invertidas. No Brasil a longitude fica entre −75 e −28.
function fixAxis(f) {
  let first = null;
  turf.coordEach(f, c => { if (!first) first = c; });
  if (first && (first[0] > -28 || first[0] < -75) && first[1] <= -28 && first[1] >= -75) turf.coordEach(f, c => { const x = c[0]; c[0] = c[1]; c[1] = x; });
}
// GML simples (MapServer/i3Geo) -> GeoJSON
function gmlToGeoJSON(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const members = [...doc.getElementsByTagNameNS('*', 'featureMember'), ...doc.getElementsByTagNameNS('*', 'member')];
  const parseCoords = el => {
    const pl = el.getElementsByTagNameNS('*', 'posList')[0];
    if (pl) { const n = pl.textContent.trim().split(/\s+/).map(Number); const out = []; for (let i = 0; i + 1 < n.length; i += 2) out.push([n[i], n[i + 1]]); return out; }
    const cs = el.getElementsByTagNameNS('*', 'coordinates')[0];
    if (cs) return cs.textContent.trim().split(/\s+/).map(p => p.split(',').slice(0, 2).map(Number));
    return [];
  };
  const features = [];
  for (const m of members) {
    const feat = m.firstElementChild; if (!feat) continue;
    const polys = [...feat.getElementsByTagNameNS('*', 'Polygon')].map(pg => {
      const rings = [];
      const outer = pg.getElementsByTagNameNS('*', 'outerBoundaryIs')[0] || pg.getElementsByTagNameNS('*', 'exterior')[0];
      if (outer) rings.push(parseCoords(outer));
      [...pg.getElementsByTagNameNS('*', 'innerBoundaryIs'), ...pg.getElementsByTagNameNS('*', 'interior')].forEach(h => rings.push(parseCoords(h)));
      return rings;
    }).filter(r => r.length && r[0].length > 3);
    if (!polys.length) continue;
    const props = {};
    for (const c of feat.children) if (c.children.length === 0) props[c.localName] = c.textContent;
    features.push({ type: 'Feature', properties: props, geometry: polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys } });
  }
  return { type: 'FeatureCollection', features };
}
const bboxStr = b => b.map(v => v.toFixed(6)).join(',');

// CAR (SICAR)
const carWFS = (uf, extra) => `https://geoserver.car.gov.br/geoserver/sicar/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=sicar:sicar_imoveis_${uf.toLowerCase()}&outputFormat=application/json&srsName=EPSG:4326&maxFeatures=200${extra}`;
async function carPorCodigo(cod) {
  cod = cod.trim().toUpperCase().replace(/\s+/g, '');
  const uf = cod.slice(0, 2);
  if (!UFS.includes(uf)) throw new Error('Código do CAR deve começar com a sigla do estado, ex.: MA-2110005-...');
  let fs;
  try { fs = (await getGeo(carWFS(uf, `&CQL_FILTER=${encodeURIComponent(`cod_imovel='${cod}'`)}`))).features; }
  catch (e) {
    console.warn('SICAR falhou:', e.message);
    try { const ft = await carNaBasePorCodigo(cod, uf); if (ft) return ft; } catch (e1) { console.warn('base própria (CAR por código):', e1.message); }
    const n = CAR_CAMADA[uf]; if (n == null) throw e;
    let j;
    try { j = JSON.parse(await buscarTexto(`${ARC_CAR}/${n}/query?where=${encodeURIComponent(`cod_imovel='${cod.replace(/'/g, '')}' AND flg_ativo='t'`)}&outFields=*&returnGeometry=true&outSR=4326&f=json`)); }
    catch (e2) { console.warn('CAR do IBAMA falhou:', e2.message); throw e; }
    const g = esriParaGeoJSON(j).features; g.forEach(fixAxis); fs = carIbamaFormato(g);
  }
  if (!fs.length) throw new Error('CAR não encontrado. Confira o código.');
  return fs[0];
}
// Base própria do AgroSat: cópia diária de CAR, SIGEF, embargos, PRODES e DETER (ferramentas/base_propria.py → Cloudflare R2),
// entregue pelo servidor-ponte em /base/<UF>/. Usada quando o site do órgão está fora do ar.
const BASEP = {
  metas: new Map(), blocos: new Map(),
  // 1º: ramo "base-propria" do repositório (atualizado todo dia pelo GitHub Actions); 2º: servidor-ponte (Cloudflare R2)
  RAW: 'https://raw.githubusercontent.com/andrepereira13579-wq/agrosat/base-propria/',
  url: p => `${CONF.proxy}/base/${p}`,
  async pegar(p) {
    let r = null;
    try { r = await fetch(this.RAW + p); if (r.ok) return r; } catch (e) { r = null; }
    if (CONF.proxy) { try { const r2 = await fetch(this.url(p)); if (r2.ok || !r) return r2; } catch (e) { } }
    if (r) return r;
    throw new Error('base própria inacessível');
  },
  async meta(uf) {
    uf = String(uf || '').toUpperCase();
    if (!this.metas.has(uf)) this.metas.set(uf, (async () => {
      const r = await this.pegar(`${uf}/meta.json`);
      if (r.status === 404 || r.status === 503) throw new Error(`a base própria ainda não cobre ${uf || 'este estado'}`);
      if (!r.ok) throw new Error(`a base própria respondeu ${r.status}`);
      return r.json();
    })());
    try { return await this.metas.get(uf); } catch (e) { this.metas.delete(uf); throw e; }
  },
  tema(m, tk) {
    const T = m.temas && m.temas[tk];
    if (!T || !(T.blocos || []).length) throw new Error(`a base própria ainda não tem ${tk} deste estado`);
    if (!T._set) T._set = new Set(T.blocos);
    return T;
  },
  bloco(uf, tk, k, v) {
    const id = `${uf}/${tk}/${k}`;
    if (!this.blocos.has(id)) this.blocos.set(id, this.pegar(`${uf}/${tk}/t/${k}.json?v=${encodeURIComponent(v)}`)
      .then(r => { if (!r.ok) throw new Error(`bloco da base própria respondeu ${r.status}`); return r.json(); })
      .catch(e => { this.blocos.delete(id); throw e; }));
    return this.blocos.get(id);
  },
  // feições do tema que tocam o retângulo b = [oeste, sul, leste, norte]
  async naArea(uf, tk, b) {
    uf = String(uf || '').toUpperCase();
    const m = await this.meta(uf), T = this.tema(m, tk), t = m.tile || 0.25, ks = [];
    for (let ix = Math.floor(b[0] / t); ix <= Math.floor(b[2] / t); ix++)
      for (let iy = Math.floor(b[1] / t); iy <= Math.floor(b[3] / t); iy++) if (T._set.has(`${ix}_${iy}`)) ks.push(`${ix}_${iy}`);
    const vistos = new Set(), out = [];
    for (const bl of await Promise.all(ks.map(k => this.bloco(uf, tk, k, T.baixado)))) {
      for (const [p, g] of bl.f || []) {
        const ft = { type: 'Feature', properties: { ...p }, geometry: g }, bb = turf.bbox(ft);
        if (bb[2] < b[0] || bb[0] > b[2] || bb[3] < b[1] || bb[1] > b[3]) continue;
        const id = p.cod_imovel || p.parcela_co || p.uuid || (p.num_tad ? `${p.num_tad}/${p.serie_tad || ''}/${p.seq_tad || ''}` : '') || (JSON.stringify(bb) + (p.view_date || '') + (p.classname || ''));
        if (vistos.has(id)) continue; vistos.add(id);
        out.push(ft);
      }
    }
    out._baseT = T;
    return out;
  },
  // texto do aviso: de quando é a cópia
  aviso(fs, orgao, motivo) {
    const T = fs._baseT || {}, dt = d => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('pt-BR') : null;
    const quando = [T.carga && `carga do órgão de ${dt(T.carga)}`, T.baixado && `copiada em ${dt(T.baixado)}`].filter(Boolean).join(', ');
    const porque = motivo === 'demorou' ? `${orgao.replace(/ está$/, '')} demorou para responder` : `${orgao} fora do ar`;
    fs._reserva = `${porque}; usei a base própria do AgroSat${quando ? ` (${quando})` : ''}. O que mudou depois disso pode não aparecer.`;
    return fs;
  },
};
// Corrida: espera o órgão do governo até 'ms'. Se ele responder, usa o dado ao vivo. Se demorar, usa a base própria
// (cópia diária) e o relatório segue rápido; se a base também falhar, continua esperando o órgão.
// Se o órgão der erro antes do tempo, o erro sobe e cada consulta segue com as reservas de sempre.
const CORRIDA_MS = 7000;
async function corridaBase(vivo, base, ms = CORRIDA_MS) {
  const pv = vivo(); pv.catch(() => { });
  const t = await Promise.race([pv.then(() => 'vivo', () => 'erro'), new Promise(r => setTimeout(() => r('tempo'), ms))]);
  if (t !== 'tempo') return pv;
  try { return await base(); } catch (e) { console.warn('base própria na corrida:', e.message); return pv; }
}
// O número do CAR traz o código IBGE do município (MA-2111805-…): o índice do município diz em que blocos ele está
async function carNaBasePorCodigo(cod, uf) {
  const mun = (cod.match(/^[A-Z]{2}-(\d{7})-/) || [])[1]; if (!mun) return null;
  const m = await BASEP.meta(uf), T = BASEP.tema(m, 'car');
  const r = await BASEP.pegar(`${uf}/car/mun/${mun}.json?v=${encodeURIComponent(T.baixado)}`);
  if (!r.ok) return null;
  const ks = (await r.json())[cod]; if (!ks || !ks.length) return null;
  for (const bl of await Promise.all(ks.map(k => BASEP.bloco(uf, 'car', k, T.baixado))))
    for (const [p, g] of bl.f || []) if (p.cod_imovel === cod) return { type: 'Feature', properties: { ...p }, geometry: g };
  return null;
}
// CAR: SICAR (oficial, atualizado) e, se falhar, a cópia nacional do CAR publicada pelo IBAMA no PAMGIA
// (uma camada por estado, carga com data em dt_carga; traz versões antigas, por isso só as ativas).
const ARC_CAR = 'https://pamgia.ibama.gov.br/server/rest/services/CAR_NACIONAL/' + encodeURIComponent('Cadastro_Ambiental_Rural__Área_Imóvel_') + '/FeatureServer';
const CAR_CAMADA = { TO: 0, SP: 1, SE: 2, SC: 3, RS: 4, RR: 5, RO: 6, RN: 7, RJ: 8, PR: 9, PI: 10, PE: 11, PB: 12, PA: 13, MT: 14, MS: 15, MG: 16, MA: 17, GO: 18, ES: 19, DF: 20, CE: 21, BA: 22, AP: 23, AM: 24, AL: 25, AC: 26 };
const msData = v => v ? new Date(v).toISOString().slice(0, 10) : null;
async function carIbamaNaArea(b, uf) {
  const n = CAR_CAMADA[String(uf || '').toUpperCase()];
  if (n == null) throw new Error('estado sem camada do CAR no IBAMA');
  const vistos = new Set();
  const fs = (await arcgisNaArea(`${ARC_CAR}/${n}`, b)).filter(f => pick(f.properties, 'flg_ativo') === 't' && !vistos.has(f.properties.cod_imovel) && vistos.add(f.properties.cod_imovel));
  return carIbamaFormato(fs);
}
function carIbamaFormato(fs) {
  let carga = null;
  const out = fs.map(f => {
    const p = f.properties; if (p.dt_carga && (!carga || p.dt_carga > carga)) carga = p.dt_carga;
    return { ...f, properties: { cod_imovel: p.cod_imovel, status_imovel: p.ind_status_imovel, tipo_imovel: p.ind_tipo_imovel, area: p.num_area_imovel,
      m_fiscal: p.num_modulo_fiscal, mod_fiscal: p.num_modulo_fiscal, municipio: p.nom_municipio, uf: p.cod_uf, dat_criacao: msData(p.dat_criacao), dat_atualizacao: msData(p.dat_atualizacao), _fonte: 'ibama' } };
  });
  out._reserva = `SICAR fora do ar; usei a cópia do CAR publicada pelo IBAMA${carga ? ' (carga de ' + new Date(carga).toLocaleDateString('pt-BR') + ')' : ''}. Imóveis cadastrados ou alterados depois dessa data podem não aparecer.`;
  return out;
}
async function carNaArea(b, uf) {
  try { return await corridaBase(async () => (await getGeo(carWFS(uf, `&bbox=${bboxStr(b)}`))).features, async () => BASEP.aviso(await BASEP.naArea(uf, 'car', b), 'O SICAR', 'demorou')); }
  catch (e) {
    console.warn('SICAR falhou:', e.message);
    try { return BASEP.aviso(await BASEP.naArea(uf, 'car', b), 'SICAR'); } catch (e1) { console.warn('base própria (CAR):', e1.message); }
    try { return await carIbamaNaArea(b, uf); } catch (e2) { console.warn('CAR do IBAMA falhou:', e2.message); throw e; }
  }
}
async function carNoPonto(lon, lat, uf) {
  const d = 0.0008, fs = await carNaArea([lon - d, lat - d, lon + d, lat + d], uf);
  const pt = turf.point([lon, lat]);
  return fs.filter(f => { try { return turf.booleanPointInPolygon(pt, f); } catch { return false; } });
}
// Serviços ArcGIS (aceitam consulta direta do navegador)
const ARC_SIGEF = 'https://geo.infrasa.gov.br/server/rest/services/Hosted/Sigef_Brasil/FeatureServer/0';
const ARC_EMBARGO = 'https://pamgia.ibama.gov.br/server/rest/services/01_Publicacoes_Bases/adm_embargos_ibama_a/MapServer/0'; // camada oficial viva (a antiga embargos_siscom_brasil ficou vazia)
function esriParaGeoJSON(j) {
  if (j.error) throw new Error(j.error.message || 'a base recusou a consulta');
  const area = r => { let a = 0; for (let i = 0, k = r.length - 1; i < r.length; k = i++) a += (r[k][0] - r[i][0]) * (r[k][1] + r[i][1]); return a / 2; };
  const features = (j.features || []).filter(f => f.geometry && (f.geometry.rings || f.geometry.paths || f.geometry.x != null || f.geometry.points)).map(f => {
    const G = f.geometry, P = f.attributes || {};
    if (G.x != null) return { type: 'Feature', properties: P, geometry: { type: 'Point', coordinates: [G.x, G.y] } };
    if (G.points) return { type: 'Feature', properties: P, geometry: { type: 'MultiPoint', coordinates: G.points } };
    if (G.paths) return { type: 'Feature', properties: P, geometry: G.paths.length === 1 ? { type: 'LineString', coordinates: G.paths[0] } : { type: 'MultiLineString', coordinates: G.paths } };
    const polys = [];
    f.geometry.rings.forEach(r => { if (area(r) < 0 || !polys.length) polys.push([r]); else polys[polys.length - 1].push(r); }); // externo: sentido horário
    return { type: 'Feature', properties: f.attributes || {}, geometry: polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys } };
  });
  return { type: 'FeatureCollection', features };
}
async function arcgisNaArea(servico, b) {
  const q = `${servico}/query?where=1%3D1&geometry=${bboxStr(b)}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=true&outSR=4326&f=json`;
  let j = JSON.parse(await buscarTexto(q + '&resultRecordCount=500'));
  // camadas antigas (MapServer sem paginação) recusam resultRecordCount: repete sem ele
  if (j && j.error && /pagination/i.test(JSON.stringify(j.error))) j = JSON.parse(await buscarTexto(q));
  const fc = esriParaGeoJSON(j);
  fc.features.forEach(fixAxis);
  return fc.features;
}
// SIGEF: base nacional (Infra S.A.) e, se falhar, Acervo Fundiário do INCRA por estado (via ponte)
async function sigefNaArea(b, uf) {
  try { return await corridaBase(async () => { const fs = await arcgisNaArea(ARC_SIGEF, b); fs.forEach(f => f.properties._tema = 'SIGEF'); return fs; }, async () => BASEP.aviso(await BASEP.naArea(uf, 'sigef', b), 'O SIGEF (Infra S.A.)', 'demorou')); }
  catch (e) { console.warn('SIGEF Infra S.A. falhou:', e.message); }
  try { return BASEP.aviso(await BASEP.naArea(uf, 'sigef', b), 'SIGEF (Infra S.A.)'); } catch (e1) { console.warn('base própria (SIGEF):', e1.message); }
  const out = [];
  for (const tema of [`certificada_sigef_particular_${uf.toLowerCase()}`, `certificada_sigef_publico_${uf.toLowerCase()}`]) {
    const base = `https://acervofundiario.incra.gov.br/i3geo/ogc.php?tema=${tema}&service=WFS&version=1.0.0&request=GetFeature&typename=${tema}&bbox=${bboxStr(b)}`;
    let fc = null;
    try { fc = await getGeo(base + '&outputformat=geojson'); } catch (e) { fc = await getGeo(base); }
    fc.features.forEach(f => f.properties._tema = tema.includes('publico') ? 'Público' : 'Particular');
    out.push(...fc.features);
  }
  return out;
}
// Embargos IBAMA: PAMGIA (cópia oficial do SISCOM, atualizada 2x ao dia) e, se falhar, SISCOM
async function embargosNaArea(b, uf) {
  let erroPamgia;
  try { return uf ? await corridaBase(() => arcgisNaArea(ARC_EMBARGO, b), async () => BASEP.aviso(await BASEP.naArea(uf, 'emb', b), 'O IBAMA (PAMGIA)', 'demorou')) : await arcgisNaArea(ARC_EMBARGO, b); }
  catch (e) { erroPamgia = e; console.warn('PAMGIA falhou:', e.message); }
  if (uf) try { return BASEP.aviso(await BASEP.naArea(uf, 'emb', b), 'Embargos do IBAMA (PAMGIA)'); } catch (e1) { console.warn('base própria (embargos):', e1.message); }
  if (!CONF.proxy) throw new Error('o servidor do IBAMA (PAMGIA) não respondeu: ' + erroPamgia.message);
  const fs = (await getGeo(`https://siscom.ibama.gov.br/geoserver/publica/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=publica:vw_brasil_adm_embargo_a&outputFormat=application/json&srsName=EPSG:4326&maxFeatures=500&bbox=${bboxStr(b)}`)).features;
  fs._siscom = true;   // os agentes informam a fonte usada
  return fs;
}
// Áreas protegidas e territórios: IBAMA/PAMGIA (ArcGIS) e, se falhar, FUNAI/CMR (WFS)
const PROTEGIDAS = [
  { k: 'ti', nome: 'Terra indígena', arc: 'https://pamgia.ibama.gov.br/server/rest/services/SIGAGEO/bases/MapServer/25', wfs: 'CMR-PUBLICO:lim_terra_indigena_a', campos: ['terrai_nom', 'nome', 'ti_nome'], peso: 'grave' },
  { k: 'uc', nome: 'Unidade de conservação', arc: 'https://pamgia.ibama.gov.br/server/rest/services/BasesSincronizadas/' + encodeURIComponent('lim_unidades_conservação_mma_a') + '/MapServer/0', wfs: 'CMR-PUBLICO:lim_unidade_conservacao_federal_a', campos: ['nome_uc', 'nome', 'nome_uc1', 'nomeuc'], cat: ['categoria', 'categori3', 'cat_uc', 'grupo'], peso: 'alerta' },
  { k: 'qu', nome: 'Território quilombola', arc: 'https://pamgia.ibama.gov.br/server/rest/services/BasesSincronizadas/lim_quilombos_incra_a/MapServer/0', wfs: 'CMR-PUBLICO:lim_quilombolas_a', campos: ['nm_comunid', 'nome_comun', 'nome', 'comunidade'], peso: 'grave' },
  { k: 'as', nome: 'Assentamento (INCRA)', arc: 'https://pamgia.ibama.gov.br/server/rest/services/01_Publicacoes_Bases/assentamentos_incra/MapServer/1', wfs: 'CMR-PUBLICO:lim_assentamento_rural_a', campos: ['nome_proje', 'nome_projeto', 'nome'], peso: 'alerta' },
];
async function protegidasNaArea(b) {
  const out = {};
  await Promise.all(PROTEGIDAS.map(async P => {
    try { out[P.k] = await arcgisNaArea(P.arc, b); return; } catch (e) { console.warn(P.k, 'PAMGIA falhou:', e.message); }
    try { out[P.k] = (await getGeo(`https://cmr.funai.gov.br/geoserver/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=${P.wfs}&outputFormat=application/json&srsName=EPSG:4326&maxFeatures=200&bbox=${bboxStr(b)}`)).features; }
    catch (e) { out[P.k] = { erro: e.message }; }
  }));
  return out;
}
// PRODES (Amazônia Legal e Cerrado): ver terrabrasilis.js (tentativas, paginação, cópia local, situação de cada camada)
// Focos de queimada INPE
async function focosNaArea(b, dias) {
  if (CONF.proxy) {
    const r = await fetch(`${CONF.proxy}/focos?bbox=${bboxStr(b)}&dias=${dias}`);
    if (!r.ok) throw new Error(`ponte respondeu ${r.status}`);
    return r.json();
  }
  // sem ponte: tenta ler os arquivos diários do INPE direto
  const base = 'https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/Brasil/';
  const focos = [], arquivos = []; let bloqueado = 0;
  await Promise.all(Array.from({ length: dias + 1 }, async (_, k) => {
    const nome = `focos_diario_br_${isoDay(new Date(Date.now() - k * 864e5)).replace(/-/g, '')}.csv`;
    try {
      const r = await fetch(base + nome); if (!r.ok) return;
      const linhas = (await r.text()).split(/\r?\n/), cab = linhas[0].split(',').map(s => s.trim().toLowerCase());
      const iLat = cab.indexOf('lat'), iLon = cab.indexOf('lon'); arquivos.push(nome);
      for (let i = 1; i < linhas.length; i++) {
        const c = linhas[i].split(','), lat = +c[iLat], lon = +c[iLon];
        if (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]) { const o = {}; cab.forEach((h, j) => o[h] = c[j]); focos.push(o); }
      }
    } catch (e) { bloqueado++; }
  }));
  if (!arquivos.length && bloqueado) throw new Error('o INPE não aceita consulta direta do navegador. Configure o servidor-ponte em ⚙ Configurações.');
  return { arquivos, focos };
}
// Clima (Open-Meteo, sem chave)
async function climaNoPonto(lon, lat) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m&daily=precipitation_sum,temperature_2m_max,temperature_2m_min&past_days=30&forecast_days=7&timezone=auto`;
  const r = await fetch(u); if (!r.ok) throw new Error(`clima respondeu ${r.status}`);
  return r.json();
}

// datas: texto 'AAAA-MM-DD…' ou número em milissegundos (ArcGIS)
function dataISO(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' || /^\d{11,}$/.test(String(v))) { const d = new Date(+v); return isNaN(d) ? '' : d.toISOString().slice(0, 10); }
  return String(v).slice(0, 10);
}
// ---------- Geometria auxiliar ----------
function farmFeature(f) { return f.polys.length === 1 ? turf.polygon(f.polys[0]) : turf.multiPolygon(f.polys); }
function interHa(a, b) {
  try { const i = turf.intersect(a, b); return i ? turf.area(i) / 1e4 : 0; } catch (e) { return 0; }
}
function distKm(farmF, feat) {
  try {
    if (interHa(farmF, feat) > 0) return 0;
    const line = turf.polygonToLine(farmF);
    let best = Infinity;
    turf.coordEach(feat, c => {
      const lines = line.type === 'FeatureCollection' ? line.features : [line];
      for (const l of lines) best = Math.min(best, turf.pointToLineDistance(turf.point(c), l, { units: 'kilometers' }));
    });
    return best;
  } catch (e) { return NaN; }
}
const ha = (v, d) => `${fmt(v, d != null ? d : v < 10 ? 2 : v < 100 ? 1 : 0)} ha`;
const pick = (p, ...ks) => { for (const k of ks) { const hit = Object.keys(p).find(x => x.toLowerCase() === k); if (hit && p[hit] !== null && p[hit] !== '') return p[hit]; } return null; };

// ---------- Diagnóstico ----------
// Camadas do resultado da Situação: uma por tema, cada uma liga/desliga no botão de camadas do mapa.
// Ao abrir, só os contornos (CAR, SIGEF, embargos) aparecem; PRODES, áreas protegidas e focos o usuário liga.
// Um toque no mapa mostra TUDO o que está ligado naquele ponto (CAR + PRODES + …), sem uma camada esconder a outra.
const DL = { group: null, grupos: {}, itens: {}, atual: null };
const DL_NOMES = { car: 'CAR dos imóveis', sigef: 'SIGEF / INCRA', emb: 'Embargos IBAMA', prodes: 'Desmatamento PRODES', prot: 'Áreas protegidas e territórios', fogo: 'Focos de queimada', credito: 'Crédito rural (Sicor)', outros: 'Outros resultados' };
const DL_LIGADOS = new Set(['car', 'sigef', 'emb']);
function grupoDiag(k) {
  k = k || DL.atual || 'outros';
  if (!DL.grupos[k]) {
    const g = L.layerGroup(); DL.grupos[k] = g;
    if (DL_LIGADOS.has(k)) g.addTo(map);
    try { if (typeof ctrlCamadas !== 'undefined' && ctrlCamadas) ctrlCamadas.addOverlay(g, `🔎 Resultado: ${DL_NOMES[k] || k}`); } catch (e) { }
  }
  return DL.grupos[k];
}
function infoNoPonto(latlng, clicado) {
  const pt = turf.point([latlng.lng, latlng.lat]), secs = [];
  for (const k of ['car', 'sigef', 'emb', 'prodes', 'prot', 'fogo', 'credito', 'outros']) {
    const g = DL.grupos[k]; if (!g || !map.hasLayer(g)) continue;
    const its = (DL.itens[k] || []).filter(it => {
      if (it === clicado) return true;
      if (!/Polygon/.test((it.ft.geometry || {}).type || '')) return false;
      try { return turf.booleanPointInPolygon(pt, it.ft); } catch (e) { return false; }
    });
    if (!its.length) continue;
    if (k === 'car') its.sort((a, b) => (b.proprio - a.proprio) || a.area - b.area);
    secs.push(`<div style="font-size:12px;font-weight:700;color:#2f9e4f;margin:2px 0 4px">${DL_NOMES[k]}${its.length > 1 ? ` · ${its.length} neste ponto` : ''}</div>${its.map(i => i.html).join('<hr>')}`);
  }
  if (!secs.length && clicado) secs.push(clicado.html);
  if (!secs.length) return;
  L.popup({ maxHeight: 380, maxWidth: 320 }).setLatLng(latlng).setContent(secs.join('<hr style="border:0;border-top:2px solid #9aa">')).openOn(map);
}
function limparDiag() {
  if (DL.group) { DL.group.remove(); DL.group = null; }
  for (const g of Object.values(DL.grupos)) { g.remove(); try { if (typeof ctrlCamadas !== 'undefined' && ctrlCamadas) ctrlCamadas.removeLayer(g); } catch (e) { } }
  DL.grupos = {}; DL.itens = {};
}

async function rodarDiagnostico() {
  const f = farm(); if (!f) return;
  window.registrarUso && registrarUso('situacao');
  const box = $('diagBox'); limparDiag();
  const F = farmFeature(f);
  const fb = turf.bbox(F);
  const viz = turf.bbox(turf.buffer(F, CONF.raioKm, { units: 'kilometers' }));
  const centro = turf.centroid(F).geometry.coordinates;
  const uf = f.uf || 'MA';
  DL.group = L.layerGroup().addTo(map);
  const secoes = [
    ['car', 'CAR e sobreposições', () => carNaArea(fb, uf)],
    ['sigef', 'SIGEF / INCRA', () => sigefNaArea(fb, uf)],
    ['emb', 'Embargos IBAMA', () => embargosNaArea(viz, uf)],
    ['prodes', 'Desmatamento PRODES', () => prodesNaArea(fb, uf)],
    ['prot', 'Áreas protegidas e territórios', () => protegidasNaArea(viz)],
    ['fogo', `Focos de queimada (${CONF.diasFocos} dias)`, () => focosNaArea(viz, CONF.diasFocos)],
    ['credito', 'Crédito rural (Sicor / Banco Central)', () => creditoNaArea(fb)],
    ['clima', 'Clima', () => climaNoPonto(centro[0], centro[1])],
  ];
  box.innerHTML = secoes.map(([k, t]) => `<div class="dcard" id="d-${k}"><div class="dh"><span class="dot wait"></span><b>${t}</b></div><div class="db hint">Consultando…</div></div>`).join('');
  S.diag = { data: new Date().toISOString(), itens: {} };
  $('btnDiag').disabled = true;
  await Promise.all(secoes.map(async ([k, t, fn]) => {
    try {
      const res = await fn();
      S.diag.raw = S.diag.raw || {}; S.diag.raw[k] = res;
      DL.atual = k;
      let out; try { out = RENDER[k](res, F, f); } finally { DL.atual = null; }
      S.diag.itens[k] = { titulo: t, ...out };
    } catch (e) {
      console.error(k, e);
      S.diag.itens[k] = { titulo: t, nivel: 'erro', resumo: 'Não consegui consultar agora: ' + e.message, detalhes: '' };
    }
    pintarCard(k);
  }));
  // aviso preventivo de crédito rural: PRODES depois de 31/07/2019 x porte do imóvel (regra do CMN)
  try {
    const it = S.diag.itens.prodes, an = it && it.prodes;
    S.diag.itens.aviso = { titulo: 'Aviso de crédito rural (PRODES após 31/07/2019)', ...avisoCreditoRural(an, mfDoCar(S.diag.raw && S.diag.raw.car, F, f)) };
    const ref = $('d-prodes');
    if (ref && !$('d-aviso')) ref.insertAdjacentHTML('afterend', `<div class="dcard" id="d-aviso"><div class="dh"><span class="dot wait"></span><b>${S.diag.itens.aviso.titulo}</b></div><div class="db hint"></div></div>`);
    pintarCard('aviso');
  } catch (e) { console.warn('aviso crédito', e); }
  $('btnDiag').disabled = false;
}
function pintarCard(k) {
  const it = S.diag.itens[k], el = $('d-' + k); if (!el) return;
  el.querySelector('.dot').className = 'dot ' + it.nivel;
  el.querySelector('.db').className = 'db';
  el.querySelector('.db').innerHTML = `<p class="dres">${it.resumo}</p>${it.detalhes ? `<details><summary>Detalhes</summary>${it.detalhes}</details>` : ''}${it.extra || ''}`;
  if (it.chart) it.chart();
}
function camada(feats, style, popup) {
  const k = DL.atual || 'outros', g = grupoDiag(k);
  feats.forEach(ft => {
    const it = { ft, html: popup(ft) }; (DL.itens[k] = DL.itens[k] || []).push(it);
    L.geoJSON(ft, { style, pointToLayer: (gg, ll) => L.circleMarker(ll, style) }).on('click', e => { L.DomEvent.stop(e); infoNoPonto(e.latlng, it); }).addTo(g);
  });
}
const tabela = (cab, linhas) => `<table class="tb"><tr>${cab.map(c => `<th>${c}</th>`).join('')}</tr>${linhas.map(l => `<tr>${l.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;

const RENDER = {
  prot(res, F) {
    const linhas = [], falhas = [];
    let nivel = 'ok';
    for (const P of PROTEGIDAS) {
      const fs = res[P.k];
      if (!fs || fs.erro) { falhas.push(P.nome); continue; }
      for (const ft of fs) {
        const oh = interHa(F, ft), km = oh > 0 ? 0 : distKm(F, ft);
        if (oh <= 0 && !(km <= CONF.raioKm)) continue;
        const nome = pick(ft.properties, ...P.campos) || P.nome, cat = P.cat ? pick(ft.properties, ...P.cat) : '';
        linhas.push({ P, ft, nome, cat, oh, km });
        if (oh > 0.01) nivel = (P.peso === 'grave' || nivel === 'grave') ? 'grave' : 'alerta';
      }
    }
    camada(linhas.map(l => l.ft), { color: '#b26bff', weight: 2, fillColor: '#b26bff', fillOpacity: .25 }, ft => `<b>Área protegida</b>`);
    const dentro = linhas.filter(l => l.oh > 0.01), perto = linhas.filter(l => l.oh <= 0.01);
    let resumo;
    if (!dentro.length && !perto.length) resumo = `Nenhuma terra indígena, unidade de conservação, território quilombola ou assentamento na área nem em até ${CONF.raioKm} km.`;
    else {
      resumo = dentro.length ? `<b>Sobreposição com ${dentro.map(l => `${l.P.nome.toLowerCase()} "${esc(l.nome)}" (${ha(l.oh)})`).join('; ')}.</b>` : 'Nenhuma sobreposição com a área.';
      if (perto.length) { resumo += ` No entorno de ${CONF.raioKm} km: ${perto.map(l => `${l.P.nome.toLowerCase()} "${esc(l.nome)}" a ${fmt(l.km, 1)} km`).join('; ')}.`; if (nivel === 'ok') nivel = 'alerta'; }
      if (dentro.some(l => l.P.k === 'uc')) resumo += ' Confira a categoria da UC: APA e RDS admitem uso agropecuário com regras; parques e reservas biológicas não.';
    }
    if (falhas.length) { resumo += ` <i>Não consegui consultar: ${falhas.join(', ')}.</i>`; if (falhas.length === PROTEGIDAS.length) nivel = 'erro'; }
    return { nivel, resumo, detalhes: linhas.length ? tabela(['Tipo', 'Nome', 'Categoria', 'Situação'], linhas.map(l => [l.P.nome, esc(l.nome), esc(l.cat || '—'), l.oh > 0.01 ? `<b>dentro (${ha(l.oh)})</b>` : `${fmt(l.km, 1)} km`])) : '' };
  },
  car(feats, F, f) {
    const areaF = turf.area(F) / 1e4;
    const rows = feats.map(ft => {
      const p = ft.properties, oh = interHa(F, ft);
      return { ft, cod: pick(p, 'cod_imovel') || '—', st: pick(p, 'status_imovel') || '', area: +pick(p, 'area', 'num_area') || turf.area(ft) / 1e4, mun: pick(p, 'municipio', 'nom_munici') || '', tipo: pick(p, 'tipo_imovel') || '', cond: pick(p, 'condicao', 'des_condic') || '', oh };
    }).filter(r => r.oh > 0.01).sort((a, b) => b.oh - a.oh);
    const proprio = f.car ? rows.find(r => r.cod === f.car) : rows.find(r => r.oh / areaF > 0.8);
    // toque em cada contorno amarelo: dados públicos do CAR daquele imóvel
    const porFt = new Map(rows.map(r => [r.ft, r]));
    const fichaCAR = ft => {
      const r = porFt.get(ft), p = ft.properties || {}, mf = pick(p, 'mod_fiscal', 'modulo_fiscal', 'num_modulo'), dt = pick(p, 'dat_criacao', 'data_criacao', 'data_inscricao', 'dat_atualizacao');
      const geo = turf.area(ft) / 1e4;
      return `<div style="min-width:210px"><b>CAR ${r === proprio ? '(desta fazenda)' : 'sobreposto'}</b><br><span style="font-size:11px;word-break:break-all">${esc(r.cod)}</span>
        <table class="tb" style="margin-top:4px">
        <tr><td>Área declarada</td><td><b>${ha(r.area)}</b></td></tr>
        ${Math.abs(geo - r.area) / Math.max(r.area, 1) > 0.05 ? `<tr><td>Área do desenho</td><td>${ha(geo)}</td></tr>` : ''}
        <tr><td>Dentro desta fazenda</td><td><b>${ha(Math.min(r.oh, areaF))}</b> (${fmt(Math.min(100, r.oh / areaF * 100), 0)}% da fazenda)</td></tr>
        <tr><td>Situação</td><td>${STATUS_CAR[r.st] || esc(r.st || '—')}</td></tr>
        ${r.cond ? `<tr><td>Condição</td><td>${esc(r.cond)}</td></tr>` : ''}
        ${r.tipo ? `<tr><td>Tipo</td><td>${esc({ IRU: 'Imóvel rural', AST: 'Assentamento', PCT: 'Povos e comunidades tradicionais' }[r.tipo] || r.tipo)}</td></tr>` : ''}
        ${mf ? `<tr><td>Módulos fiscais</td><td>${fmt(+mf, 2)}</td></tr>` : ''}
        ${r.mun ? `<tr><td>Município</td><td>${esc(r.mun)}</td></tr>` : ''}
        ${dt ? `<tr><td>Inscrição</td><td>${esc(String(dt).slice(0, 10))}</td></tr>` : ''}
        </table><span style="font-size:11px;color:#888">O CAR público não traz nome do imóvel nem do proprietário (LGPD).</span></div>`;
    };
    // um toque mostra TODOS os CAR que passam naquele ponto (e o que mais estiver ligado ali: PRODES, embargos…)
    const gCar = grupoDiag('car');
    rows.forEach(r => {
      const it = { ft: r.ft, html: fichaCAR(r.ft), proprio: r === proprio, area: r.area }; (DL.itens.car = DL.itens.car || []).push(it);
      L.geoJSON(r.ft, { style: { color: '#ffd400', weight: 3, fill: true, fillOpacity: 0.01 } }).on('click', e => { L.DomEvent.stop(e); infoNoPonto(e.latlng, it); }).addTo(gCar);
    });
    const outros = rows.filter(r => r !== proprio && r.oh > 0.5);
    let nivel = 'ok', resumo;
    const reserva = feats._reserva ? ` <i>(${esc(feats._reserva)})</i>` : '';
    if (!rows.length) { nivel = 'alerta'; resumo = 'Nenhum CAR encontrado sobre esta área.'; }
    else {
      resumo = proprio ? `CAR <b>${esc(proprio.cod)}</b> · ${STATUS_CAR[proprio.st] || proprio.st || 'situação não informada'} · ${ha(proprio.area)} declarados${proprio.mun ? ' · ' + esc(proprio.mun) : ''}.` : 'Nenhum CAR cobre a maior parte da área.';
      if (proprio && ['SU', 'CA'].includes(proprio.st)) nivel = 'grave';
      else if (proprio && proprio.st === 'PE') nivel = 'alerta';
      if (outros.length) { nivel = nivel === 'grave' ? 'grave' : 'alerta'; resumo += ` <b>${outros.length} outro(s) CAR sobreposto(s)</b>, somando ${ha(outros.reduce((s, r) => s + r.oh, 0))} dentro da área.`; }
    }
    resumo += reserva;
    return { nivel, resumo, detalhes: rows.length ? tabela(['Código CAR', 'Situação', 'Área declarada', 'Sobre a fazenda'], rows.map(r => [esc(r.cod), STATUS_CAR[r.st] || esc(r.st), ha(r.area), `${ha(Math.min(r.oh, areaF))} (${fmt(Math.min(100, r.oh / areaF * 100), 0)}%)`])) : '' };
  },
  sigef(feats, F) {
    const areaF = turf.area(F) / 1e4;
    const rows = feats.map(ft => ({ ft, p: ft.properties, oh: interHa(F, ft) })).filter(r => r.oh > 0.01).sort((a, b) => b.oh - a.oh);
    camada(rows.map(r => r.ft), { color: '#00e5ff', weight: 2, fill: false }, ft => `<b>SIGEF</b><br>${esc(pick(ft.properties, 'nome_area', 'parcela_co', 'codigo_imo') || '')}`);
    const cob = rows.reduce((s, r) => s + r.oh, 0);
    let nivel = 'ok', resumo;
    if (!rows.length) { nivel = 'alerta'; resumo = 'Nenhuma parcela certificada no SIGEF sobre esta área. A área pode não estar georreferenciada/certificada no INCRA.'; }
    else { if (cob / areaF < 0.8) nivel = 'alerta'; resumo = `${rows.length} parcela(s) certificada(s) cobrindo ${ha(cob)} (${fmt(Math.min(100, cob / areaF * 100), 0)}% da área).${rows.length > 1 ? ' Confira se todas pertencem ao mesmo imóvel.' : ''}${cob / areaF < 0.8 ? ' Parte da área não está certificada.' : ''}`; }
    if (feats._reserva) resumo += ` <i>(${esc(feats._reserva)})</i>`;
    return { nivel, resumo, detalhes: rows.length ? tabela(['Denominação', 'Código/parcela', 'Situação', 'Sobre a fazenda'], rows.map(r => [esc(pick(r.p, 'nome_area', 'nome_imove', 'denominaca') || '—'), esc(pick(r.p, 'parcela_co', 'codigo_imo', 'cod_imovel') || '—'), esc(pick(r.p, 'situacao_i', 'situ_imov', 'status') || r.p._tema || ''), ha(r.oh)])) : '' };
  },
  emb(feats, F) {
    const rows = feats.map(ft => {
      const p = ft.properties, oh = interHa(F, ft);
      return { ft, oh, km: oh > 0 ? 0 : distKm(F, ft), tad: pick(p, 'num_tad', 'numero_tad', 'nr_tad', 'seq_tad') || '—', data: dataISO(pick(p, 'dat_embargo', 'dat_embarg', 'data_tad', 'dat_ult_al')), mun: pick(p, 'nom_municipio', 'municipio', 'nom_munici') || '', inf: pick(p, 'des_infracao', 'des_tad', 'des_infrac', 'infracao', 'des_embargo') || '', area: +pick(p, 'qtd_area_embargada', 'qtd_area_e', 'area_ha', 'qtd_area_d') || turf.area(ft) / 1e4 };
    }).filter(r => r.oh > 0 || r.km <= CONF.raioKm).sort((a, b) => a.km - b.km);
    camada(rows.map(r => r.ft), { color: '#ff3b3b', weight: 2, fillColor: '#ff3b3b', fillOpacity: .35 }, ft => `<b>Embargo IBAMA</b><br>TAD ${esc(pick(ft.properties, 'num_tad', 'seq_tad') || '')}`);
    const dentro = rows.filter(r => r.oh > 0), perto = rows.filter(r => !r.oh);
    let nivel = 'ok', resumo = `Nenhum embargo do IBAMA na área nem em até ${CONF.raioKm} km.`;
    if (dentro.length) { nivel = 'grave'; resumo = `<b>${dentro.length} embargo(s) dentro da área</b>, somando ${ha(dentro.reduce((s, r) => s + r.oh, 0))}.`; }
    if (perto.length) { if (nivel === 'ok') nivel = 'alerta'; resumo += ` ${perto.length} embargo(s) no entorno de ${CONF.raioKm} km.`; resumo = resumo.replace(`Nenhum embargo do IBAMA na área nem em até ${CONF.raioKm} km. `, 'Nenhum embargo dentro da área. '); }
    if (feats._reserva) resumo += ` <i>(${esc(feats._reserva)})</i>`;
    return { nivel, resumo, detalhes: rows.length ? tabela(['TAD', 'Data', 'Infração', 'Área', 'Distância'], rows.map(r => [esc(r.tad), r.data ? dBR(r.data) : '—', esc(String(r.inf).slice(0, 90)), ha(r.area), r.oh ? `<b>dentro (${ha(r.oh)})</b>` : `${fmt(r.km, 1)} km`])) : '' };
  },
  prodes(feats, F) {
    const info = feats._prodes;
    const sit = info ? `<p class="hint">${esc(prodesSituacaoTexto(info))}</p>` : '';
    // Última consulta válida guardada no aparelho: só das camadas que falharam agora, sempre separada e datada
    const copiaTxt = () => {
      if (!info || !info.copia.length) return '';
      const cf = info.copia.flatMap(c => c.features.map(f => ({ ...f, properties: { ...f.properties } })));
      const an = prodesAnalise(F, cf, info);
      const datas = [...new Set(info.copia.map(c => dBR(c.salvo_em)))].join(', ');
      return `<div class="hint" style="border-left:3px solid #999;padding-left:8px;margin-top:6px"><b>Última consulta válida (${datas}, guardada neste aparelho) — não é a situação atual:</b> ${an.rows.length ? `${ha(an.totalHa)} de desmatamento mapeado dentro da área (${fmt(an.totalPct, 1)}% do imóvel).` : 'nenhum desmatamento mapeado dentro da área.'}</div>`;
    };
    if (!info || info.situacao === 'indisponivel') {
      return { nivel: 'erro', indisponivel: true, resumo: '<b>Não consultado – indisponibilidade do serviço.</b> O TerraBrasilis (INPE) não respondeu ao PRODES depois de várias tentativas; as demais análises não são afetadas. Gere o relatório de novo mais tarde.', detalhes: sit + copiaTxt() };
    }
    const an = prodesAnalise(F, feats, info);
    const semCob = info.cobertura && !info.cobertura.ok ? info.cobertura : null;
    if (semCob) an.semCobertura = semCob;
    const cor = { incremento: '#ff9800', residuo: '#c77800', acumulado: '#8d6e63' };
    an.rows.forEach(r => camada([r.ft], { color: cor[r.tipo], weight: 1, fillColor: cor[r.tipo], fillOpacity: .45 }, ft => `<b>PRODES ${esc(r.bioma)}</b><br>${r.tipo === 'acumulado' ? 'acumulado até ' + r.ano : r.tipo === 'residuo' ? 'resíduo ' + r.ano : 'incremento ' + r.ano}${r.data_imagem ? '<br>imagem de ' + dBR(r.data_imagem) : ''}<br>${ha(r.ha)} na área`));
    const parcial = info.situacao === 'parcial' ? ' <i>(consulta parcial: parte das camadas do INPE não respondeu; veja abaixo)</i>' : '';
    let nivel = 'ok', resumo = `Nenhuma supressão de vegetação nativa mapeada pelo PRODES dentro da área.${parcial}`;
    if (an.rows.length) {
      nivel = an.incremento.pos2008Ha > 0 ? 'alerta' : 'ok';
      const p = [`${ha(an.totalHa)} de supressão mapeada pelo PRODES dentro da área (${fmt(an.totalPct, 1)}% do imóvel)`];
      if (an.acumulado.ha > 0) p.push(`${ha(an.acumulado.ha)} de desmatamento acumulado antigo (até ${an.acumulado.ate.join('/')})`);
      if (an.incremento.ha > 0) p.push(`${ha(an.incremento.ha)} em incrementos anuais`);
      if (an.residuo.ha > 0) p.push(`${ha(an.residuo.ha)} de resíduo`);
      resumo = p.join('; ') + '.';
      resumo += an.incremento.pos2008Ha > 0 ? ` <b>${ha(an.incremento.pos2008Ha)} depois de 2008</b> (${fmt(an.incremento.pos2008Pct, 1)}% do imóvel; após o marco de 22/07/2008 do Código Florestal; verifique se havia autorização).` : ' Nada mapeado depois de 2008.';
      if (an.novo.ano) resumo += an.novo.ha > 0 ? ` <b>Incremento novo (PRODES ${an.novo.ano}, o mais recente publicado): ${ha(an.novo.ha)}.</b>` : ` Nenhum incremento no ano mais recente publicado (${an.novo.ano}).`;
      resumo += parcial;
    }
    if (semCob) { nivel = an.rows.length && nivel !== 'ok' ? nivel : 'erro'; resumo = prodesSemCoberturaTxt(semCob) + (an.rows.length ? ' Registro parcial encontrado: ' + resumo : ''); }
    const nomeT = { incremento: 'Incremento anual', residuo: 'Resíduo', acumulado: 'Acumulado' };
    const linhas = an.rows.slice().sort((a, b) => (b.ano || 0) - (a.ano || 0)).map(r => [esc(nomeT[r.tipo] + (r.novo ? ' (novo)' : '')), r.tipo === 'acumulado' ? 'até ' + r.ano : (Number.isNaN(r.ano) ? '—' : r.ano), esc(r.bioma), ha(r.ha), fmt(r.pct, 2) + '%', r.data_imagem ? dBR(r.data_imagem) : '—']);
    const anos = Object.keys(an.incremento.porAno).sort();
    const detalhes = (anos.length ? tabela(['Ano PRODES', 'Incremento na área'], anos.map(a => [a, ha(an.incremento.porAno[a])])) : '') +
      (linhas.length ? tabela(['Tipo', 'Ano', 'Bioma', 'Área na fazenda', '% do imóvel', 'Data da imagem'], linhas) : '') +
      sit + copiaTxt() +
      '<p class="hint">PRODES: mapeamento anual do INPE (Landsat, 30 m); o ano PRODES vai de agosto a julho. Acumulado = desmatamento antigo consolidado (até 2000 no Cerrado, até 2007 na Amazônia); incremento = desmatamento novo de cada ano; resíduo = desmatamento de anos anteriores identificado depois (por nuvem, por exemplo). Áreas pequenas podem não aparecer. Registro do PRODES indica alteração da cobertura vista por satélite; não significa, por si, infração.</p>';
    return { nivel, resumo, detalhes, prodes: an };
  },
  fogo(res, F) {
    const fs = (res.focos || []).map(o => ({ o, pt: turf.point([+o.lon, +o.lat]) }));
    const dentro = fs.filter(x => { try { return turf.booleanPointInPolygon(x.pt, F); } catch { return false; } });
    const perto = fs.filter(x => !dentro.includes(x)).map(x => ({ ...x, km: distKm(F, x.pt) })).filter(x => x.km <= CONF.raioKm);
    [...dentro, ...perto].forEach(x => L.circleMarker([+x.o.lat, +x.o.lon], { radius: 6, color: '#fff', weight: 1, fillColor: '#ff5a00', fillOpacity: 1 }).bindPopup(`<b>Foco de queimada</b><br>${esc(x.o.data_hora_gmt || '')}<br>${esc(x.o.satelite || '')}`).addTo(grupoDiag("fogo")));
    let nivel = 'ok', resumo = `Nenhum foco de queimada na área nem em até ${CONF.raioKm} km nos últimos ${CONF.diasFocos} dias.`;
    if (dentro.length) { nivel = 'grave'; resumo = `<b>${dentro.length} foco(s) dentro da área</b> nos últimos ${CONF.diasFocos} dias${perto.length ? `, e mais ${perto.length} a menos de ${CONF.raioKm} km` : ''}.`; }
    else if (perto.length) { nivel = 'alerta'; resumo = `${perto.length} foco(s) a menos de ${CONF.raioKm} km nos últimos ${CONF.diasFocos} dias. O mais próximo a ${fmt(Math.min(...perto.map(p => p.km)), 1)} km.`; }
    const all = [...dentro.map(x => ({ ...x, km: 0 })), ...perto].sort((a, b) => String(b.o.data_hora_gmt).localeCompare(String(a.o.data_hora_gmt)));
    return { nivel, resumo, detalhes: all.length ? tabela(['Data/hora (UTC)', 'Satélite', 'Distância', 'Dias sem chuva'], all.slice(0, 50).map(x => [esc(x.o.data_hora_gmt || ''), esc(x.o.satelite || ''), x.km ? `${fmt(x.km, 1)} km` : '<b>dentro</b>', esc(x.o.numero_dias_sem_chuva || '—')])) : '' };
  },
  clima(j) {
    const d = j.daily, hoje = isoDay(new Date());
    const idx = d.time.findIndex(t => t >= hoje);
    const passado = d.precipitation_sum.slice(0, idx < 0 ? d.time.length : idx), futuro = idx < 0 ? [] : d.precipitation_sum.slice(idx);
    const chuva30 = passado.reduce((s, v) => s + (v || 0), 0), chuva7 = futuro.reduce((s, v) => s + (v || 0), 0);
    let semChuva = 0; for (let i = passado.length - 1; i >= 0 && (passado[i] || 0) < 1; i--) semChuva++;
    const c = j.current || {};
    const resumo = `Agora: <b>${fmt(c.temperature_2m, 0)} °C</b>, umidade ${fmt(c.relative_humidity_2m, 0)}%. Chuva nos últimos 30 dias: <b>${fmt(chuva30, 0)} mm</b> · ${semChuva} dia(s) seguidos sem chuva. Previsão para 7 dias: <b>${fmt(chuva7, 0)} mm</b>.`;
    const id = 'climaChart' + Date.now();
    return {
      nivel: 'info', resumo, extra: `<div class="chartbox sm"><canvas id="${id}"></canvas></div>`,
      dados: { chuva30, chuva7, semChuva, temp: c.temperature_2m },
      chart: () => {
        const el = document.getElementById(id); if (!el) return;
        if (S.climaChart) S.climaChart.destroy();
        S.climaChart = new Chart(el, {
          data: {
            labels: d.time.map(t => dBR(t).slice(0, 5)),
            datasets: [
              { type: 'bar', label: 'Chuva (mm)', data: d.precipitation_sum, backgroundColor: d.time.map(t => t >= hoje ? '#5aa9ff' : '#2f6fb3'), yAxisID: 'y' },
              { type: 'line', label: 'Máx (°C)', data: d.temperature_2m_max, borderColor: '#f2c14e', pointRadius: 0, tension: .3, yAxisID: 'y2' },
            ],
          },
          options: {
            responsive: true, maintainAspectRatio: false,
            scales: { y: { ticks: { color: '#9db3a4' }, grid: { color: '#24382b' }, title: { display: true, text: 'mm', color: '#9db3a4' } }, y2: { position: 'right', ticks: { color: '#9db3a4' }, grid: { display: false } }, x: { ticks: { color: '#9db3a4', maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } } },
            plugins: { legend: { labels: { color: '#e8f0ea' } } },
          },
        });
      },
    };
  },
};

// ---------- Camadas de referência no mapa (WMS: só imagem, não precisa da ponte) ----------
function camadasReferencia(uf) {
  uf = (uf || 'MA').toLowerCase();
  const o = { format: 'image/png', transparent: true, version: '1.1.1', maxZoom: 19 };
  return {
    'CAR (imóveis)': L.tileLayer.wms('https://geoserver.car.gov.br/geoserver/sicar/wms', { ...o, layers: `sicar:sicar_imoveis_${uf}` }),
    'SIGEF particular': L.tileLayer.wms(`https://acervofundiario.incra.gov.br/i3geo/ogc.php?tema=certificada_sigef_particular_${uf}`, { ...o, layers: `certificada_sigef_particular_${uf}` }),
    'Embargos IBAMA': L.tileLayer.wms('https://siscom.ibama.gov.br/geoserver/publica/wms', { ...o, layers: 'publica:vw_brasil_adm_embargo_a' }),
    'PRODES Cerrado': L.tileLayer.wms('https://terrabrasilis.dpi.inpe.br/geoserver/prodes-cerrado-nb/wms', { ...o, layers: 'prodes-cerrado-nb:yearly_deforestation' }),
    'PRODES Amazônia': L.tileLayer.wms('https://terrabrasilis.dpi.inpe.br/geoserver/prodes-legal-amz/wms', { ...o, layers: 'prodes-legal-amz:yearly_deforestation' }),
  };
}

// ---------- Relatório (imprimir / salvar em PDF) ----------
function imagemNDVIcomContorno() {
  const res = S.result; if (!res || res.isDiff) return null;
  const f = farm(), g = res.g, fwd = toUTM(g.epsg);
  const img = new Image(); img.src = renderCanvas(res, 'ndvi', false);
  return new Promise(ok => {
    img.onload = () => {
      const k = Math.max(1, Math.round(900 / Math.max(g.W, g.H)));
      const cv = document.createElement('canvas'); cv.width = g.W * k; cv.height = g.H * k;
      const ctx = cv.getContext('2d'); ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.imageSmoothingEnabled = S.suave; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, cv.width, cv.height);
      const desenha = (rings, lw) => rings.forEach(r => {
        ctx.lineWidth = lw; ctx.beginPath();
        r.forEach((c, i) => { const [x, y] = fwd(c); const px = (x - g.bbox[0]) / g.res * k, py = (g.bbox[3] - y) / g.res * k; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
        ctx.closePath(); ctx.stroke();
      });
      ctx.strokeStyle = '#111';
      (f.divs || []).forEach(dv => {
        desenha(dv.rings, 1);
        const c = turf.centroid(turf.polygon(dv.rings)).geometry.coordinates, [x, y] = fwd(c);
        ctx.font = `bold ${Math.round(Math.max(12, Math.min(22, cv.width * 0.022)))}px system-ui`; ctx.textAlign = 'center'; ctx.fillStyle = '#111';
        ctx.fillText(dv.nome, (x - g.bbox[0]) / g.res * k, (g.bbox[3] - y) / g.res * k);
      });
      ctx.lineWidth = 2;
      f.polys.forEach(p => p.forEach(r => {
        ctx.beginPath();
        r.forEach((c, i) => { const [x, y] = fwd(c); const px = (x - g.bbox[0]) / g.res * k, py = (g.bbox[3] - y) / g.res * k; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
        ctx.closePath(); ctx.stroke();
      }));
      ok(cv.toDataURL('image/png'));
    };
  });
}
async function gerarRelatorio(janela) {
  const f = farm(); if (!f) { if (janela) janela.close(); return; }
  const cons = CONF.consultor;
  const ndvi = await imagemNDVIcomContorno();
  const st = S.result && !S.result.isDiff ? S.result.stats : null;
  let serieImg = null;
  if (S.chart && S.seriesData && S.seriesData.length) {
    // redesenha o gráfico em fundo branco para impressão
    const cv = document.createElement('canvas'); cv.width = 900; cv.height = 320; cv.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(cv);
    const ch = new Chart(cv, { type: 'line', data: { labels: S.seriesData.map(r => dBR(r.date)), datasets: [{ label: 'NDVI', data: S.seriesData.map(r => r.ndvi), borderColor: '#1a9850', tension: .3 }, { label: 'NDRE', data: S.seriesData.map(r => r.ndre), borderColor: '#d4a017', borderDash: [4, 3], tension: .3 }] }, options: { animation: false, responsive: false, scales: { y: { min: 0, max: 1 } } } });
    serieImg = cv.toDataURL('image/png'); ch.destroy(); cv.remove();
  }
  const cor = { ok: '#1a9850', alerta: '#e0a800', grave: '#d73027', erro: '#888', info: '#2f6fb3' };
  const rot = { ok: 'Sem pendências', alerta: 'Atenção', grave: 'Crítico', erro: 'Não consultado', info: 'Informativo' };
  const diag = S.diag ? ['car', 'sigef', 'emb', 'prodes', 'prot', 'fogo', 'credito', 'clima'].map(k => S.diag.itens[k]).filter(Boolean) : [];
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório — ${esc(f.name)}</title>
<style>
 body{font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1b1b1b;margin:0;padding:24px 28px;max-width:900px}
 header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #1a9850;padding-bottom:10px;margin-bottom:16px}
 h1{font-size:20px;margin:0} h2{font-size:15px;margin:22px 0 8px;color:#1a6b3c;border-bottom:1px solid #ddd;padding-bottom:4px}
 .sub{color:#555;font-size:12px} .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
 .k{border:1px solid #ddd;border-radius:8px;padding:8px} .k b{display:block;font-size:17px}
 table{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px} th,td{border:1px solid #ddd;padding:4px 6px;text-align:left} th{background:#f2f5f3}
 .tag{display:inline-block;color:#fff;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:700}
 img{max-width:100%} .item{margin-bottom:10px;page-break-inside:avoid} details{display:block} summary{display:none}
 .grad{height:10px;border-radius:5px;background:linear-gradient(90deg,#a50026,#f46d43,#fee08b,#a6d96a,#1a9850,#006837);margin:4px 0}
 .duas{display:grid;grid-template-columns:1.4fr 1fr;gap:14px;align-items:start}
 @media (max-width:640px){.duas{grid-template-columns:1fr}.grid{grid-template-columns:1fr 1fr}header{flex-direction:column;align-items:flex-start;gap:6px}header .sub[style]{text-align:left!important}}
 footer{margin-top:26px;border-top:1px solid #ddd;padding-top:8px;font-size:11px;color:#666}
 @media print{body{padding:0} button{display:none}}
</style></head><body>
<header><div><h1>Relatório da propriedade — ${esc(f.name)}</h1>
<div class="sub">${f.owner ? 'Cliente: ' + esc(f.owner) + ' · ' : ''}${ha(f.area)} · ${esc(f.uf || '')}${f.car ? ' · CAR ' + esc(f.car) : ''}</div></div>
<div class="sub" style="text-align:right">${cons.nome ? '<b>' + esc(cons.nome) + '</b><br>' : ''}${cons.empresa ? esc(cons.empresa) + '<br>' : ''}${cons.contato ? esc(cons.contato) + '<br>' : ''}Emitido em ${dBR(isoDay(new Date()))}</div></header>
${diag.length ? `<h2>Situação ambiental e fundiária</h2>${diag.map(d => `<div class="item"><span class="tag" style="background:${cor[d.nivel]}">${rot[d.nivel]}</span> <b>${d.titulo}</b><div>${d.resumo}</div>${d.detalhes || ''}</div>`).join('')}` : '<p class="sub">Situação não verificada (aba Situação).</p>'}
${ndvi ? `<h2>Vigor da vegetação — ${dBR(S.result.it.properties.datetime)}</h2>
<div class="duas"><div><img src="${ndvi}"><div class="grad"></div><div class="sub" style="display:flex;justify-content:space-between"><span>NDVI baixo</span><span>NDVI alto</span></div></div>
<div><div class="grid" style="grid-template-columns:1fr 1fr">${st ? `<div class="k"><b>${fmt(st.mean)}</b>NDVI médio</div><div class="k"><b>${S.result.statsRE ? fmt(S.result.statsRE.mean) : '—'}</b>NDRE médio</div><div class="k"><b>${fmt(st.p10)}</b>pior 10%</div><div class="k"><b>${fmt(st.p90)}</b>melhor 10%</div>` : ''}</div>${tabelaDivs(S.result.divStats)}</div></div>` : '<p class="sub">Nenhuma imagem de satélite aberta (aba Imagens).</p>'}
${typeof CL !== 'undefined' && CL.dados ? `<h2>Clima — ${dBR(CL.dados.ini)} a ${dBR(CL.dados.fim)}</h2><div class="grid"><div class="k"><b>${fmt(CL.dados.chuva, 0)} mm</b>chuva acumulada</div><div class="k"><b>${CL.dados.diasChuva}</b>dias com chuva</div><div class="k"><b>${CL.dados.seco}</b>dias seguidos sem chuva</div><div class="k"><b>+${fmt(CL.dados.gdd, 0)}</b>soma térmica (base ${CL.dados.tb} °C)</div><div class="k"><b>${fmt(CL.dados.tmaxMed, 1)}° / ${fmt(CL.dados.tminMed, 1)}°</b>máx / mín médias</div><div class="k"><b>${fmt(CL.dados.chuvaPrev, 0)} mm</b>previsão 7 dias</div></div>` : ''}
${S.usoSolo && S.usoSolo.grupos ? `<h2>Uso do solo — ${S.usoSolo.ano} (${S.usoSolo.col})</h2><table><tr><th>Uso</th><th>ha</th><th>%</th></tr>${S.usoSolo.grupos.map(g => `<tr><td><span style="display:inline-block;width:10px;height:10px;background:${g.cor};border:1px solid #999"></span> ${g.nome}</td><td>${fmt(g.ha, 1)}</td><td>${fmt(g.pct, 1)}</td></tr>`).join('')}</table>` : ''}
${S.usoSolo && S.usoSolo.desde2008 ? `<p><b>Desde 2008:</b> vegetação nativa ${fmt(S.usoSolo.desde2008.nat08, 1)} ha em 2008 e ${fmt(S.usoSolo.desde2008.natHoje, 1)} ha em ${S.usoSolo.desde2008.fim}; ${fmt(S.usoSolo.desde2008.perdida, 1)} ha convertidos (MapBiomas 30 m).</p>` : ''}
${S.terreno ? `<h2>Relevo</h2><div class="grid"><div class="k"><b>${fmt(S.terreno.media, 1)}%</b>declividade média</div><div class="k"><b>${fmt(S.terreno.altMin, 0)}–${fmt(S.terreno.altMax, 0)} m</b>altitude</div><div class="k"><b>${fmt(S.terreno.app, 1)} ha</b>acima de 45° (APP)</div></div><table><tr><th>Classe (Embrapa)</th><th>% da área</th></tr>${S.terreno.itens.filter(i => i.pct >= 0.5).map(i => `<tr><td>${i.nome}</td><td>${fmt(i.pct, 0)}%</td></tr>`).join('')}</table>` : ''}
${serieImg ? `<h2>Histórico de NDVI</h2><img src="${serieImg}"><p class="sub">${$('serieSum').textContent}</p>` : ''}
<footer>Fontes: SICAR/SFB (CAR), INCRA (SIGEF, assentamentos, quilombolas), IBAMA/PAMGIA (embargos), FUNAI (terras indígenas), MMA/CNUC (unidades de conservação), MapBiomas (uso do solo), INPE/TerraBrasilis (PRODES), INPE/Programa Queimadas (focos), Banco Central/Sicor (crédito rural), Open-Meteo (clima), Copernicus Sentinel-2/ESA (imagens). Dados públicos consultados na data de emissão; não substituem certidões oficiais.</footer>
</body></html>`;
  mostrarDocumento(janela, html);
}

// ---------- Abrir documentos (relatório, memorial) ----------
// A janela precisa abrir no instante do toque; senão o navegador do celular bloqueia como pop-up.
// Celular e tablet: NÃO abre aba nova. No iPhone a aba do app fica em segundo plano enquanto o relatório é montado,
// o sistema congela ou descarta a aba (ela recarrega e o relatório se perde). Lá o documento abre dentro do próprio app.
function telaDeToque() {
  try { return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)) || matchMedia('(pointer: coarse)').matches; } catch (e) { return false; }
}
function abrirJanela(titulo) {
  let w = null;
  return null;   // relatórios sempre abrem dentro do app (celular e computador), sem aba nova
  try { w = window.open('', '_blank'); } catch (e) { w = null; }
  if (w) { try { w.document.write(`<!DOCTYPE html><meta name="viewport" content="width=device-width"><title>${titulo}</title><p style="font:16px system-ui;padding:24px">Gerando ${titulo.toLowerCase()}…</p>`); } catch (e) { } }
  return w;
}
// Barra fixa em todo documento (relatórios, memorial): Voltar, Compartilhar PDF e Baixar PDF.
// O PDF é gerado no próprio aparelho (html2canvas + jsPDF), página por página.
function comBarraVoltar(html) {
  const app = location.href.split('#')[0], base = app.replace(/[?].*$/, '').replace(/[^/]*$/, '');
  const barra = `<div class="agv-barra"><button type="button" onclick="agvFechar()">← Voltar</button><span><button type="button" id="agvShare" onclick="agvPDF('share')">📤 Compartilhar</button><button type="button" id="agvBaixar" onclick="agvPDF('baixar')">⬇️ PDF</button></span></div><div id="agvMsg" class="agv-msg" hidden></div>
<style>.agv-barra{position:sticky;top:0;z-index:99;display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;background:#14532d;margin:0 0 8px}
.agv-barra span{display:flex;gap:6px}.agv-barra button{border:0;border-radius:8px;padding:10px 12px;font:600 15px system-ui,sans-serif;background:#fff;color:#14532d;white-space:nowrap}
.agv-barra span button{background:#2fd37a;color:#08240f}.agv-barra button:disabled{opacity:.6}
.agv-msg{position:sticky;top:58px;z-index:98;margin:0 10px 8px;padding:10px 12px;border-radius:8px;background:#fff7d6;color:#5b4500;font:14px system-ui,sans-serif}
body.agv-pdf .pg{width:794px!important;max-width:none!important;margin:0 auto!important;box-shadow:none!important}
@media print{.agv-barra,.agv-msg{display:none!important}}</style>
<script>
function agvFechar(){try{if(window.parent!==window){var o=window.parent.document.getElementById('docOverlay');if(o){o.hidden=true;return;}}}catch(e){}
try{window.close();}catch(e){}setTimeout(function(){if(history.length>1)history.back();else location.href=${JSON.stringify(app)};},250);}
var agvArquivo=null;
function agvAviso(t){var m=document.getElementById('agvMsg');if(!t){m.hidden=true;return;}m.hidden=false;m.textContent=t;}
async function agvGerar(){
  var host=null;try{if(window.opener&&!window.opener.closed&&window.opener.agvGerarPDF)host=window.opener;}catch(e){}
  try{if(!host&&window.parent!==window&&window.parent.agvGerarPDF)host=window.parent;}catch(e){}
  if(!host)throw new Error('abra o relatório de novo pelo app');
  var r=await host.agvGerarPDF(document,agvAviso);
  return new File([r.buf],r.nome,{type:'application/pdf'});
}
function agvBaixar(f){var u=URL.createObjectURL(f),a=document.createElement('a');a.href=u;a.download=f.name;document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(u)},60000);}
async function agvPDF(modo){
  var bs=document.getElementById('agvShare'),bb=document.getElementById('agvBaixar');
  try{
    if(!agvArquivo){bs.disabled=bb.disabled=true;agvArquivo=await agvGerar();bs.disabled=bb.disabled=false;
      if(modo==='share'&&navigator.canShare&&navigator.canShare({files:[agvArquivo]})){
        // o celular só deixa compartilhar logo após um toque: pede um segundo toque
        bs.textContent='📤 Enviar PDF agora';agvAviso('PDF pronto ('+Math.round(agvArquivo.size/1024)+' KB). Toque em "Enviar PDF agora" para escolher WhatsApp, e-mail ou Arquivos.');return;}
    }
    if(modo==='share'&&navigator.canShare&&navigator.canShare({files:[agvArquivo]})){
      try{await navigator.share({files:[agvArquivo],title:agvArquivo.name});agvAviso('');}
      catch(e){if(e.name!=='AbortError'){agvAviso('Não deu para compartilhar daqui; baixando o PDF.');agvBaixar(agvArquivo);}}
      return;
    }
    agvBaixar(agvArquivo);agvAviso('PDF baixado ('+Math.round(agvArquivo.size/1024)+' KB). No iPhone ele abre na tela: use o botão de compartilhar do Safari para salvar em Arquivos ou enviar.');
  }catch(e){bs.disabled=bb.disabled=false;agvAviso('Não consegui gerar o PDF: '+e.message+'. Use Compartilhar > Imprimir do Safari como alternativa.');}
}
</script>`;
  return /<body[^>]*>/i.test(html) ? html.replace(/<body([^>]*)>/i, `<body$1>${barra}`) : barra + html;
}
function mostrarDocumento(w, html) {
  html = comBarraVoltar(html);
  if (w && !w.closed) { try { w.document.open(); w.document.write(html); w.document.close(); return; } catch (e) { } }
  // bloqueado: mostra dentro do próprio app
  let ov = $('docOverlay');
  if (!ov) {
    ov = document.createElement('div'); ov.id = 'docOverlay'; ov.className = 'docov';
    ov.innerHTML = '<div class="docbar"><button class="btn sm" id="docPrint">Imprimir / salvar PDF</button><button class="btn ghost sm" id="docClose">✕ Fechar</button></div><iframe id="docFrame" title="Documento" allow="web-share; clipboard-write"></iframe>';
    document.body.appendChild(ov);
    $('docClose').onclick = () => { ov.hidden = true; };
    $('docPrint').onclick = () => { try { $('docFrame').contentWindow.focus(); $('docFrame').contentWindow.print(); } catch (e) { toast('Não consegui imprimir daqui.'); } };
  }
  ov.hidden = false; $('docFrame').srcdoc = html;
}
