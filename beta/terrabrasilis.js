/* AgroSat — PRODES e DETER (INPE / TerraBrasilis), consulta robusta.

   Diagnóstico (17/12/2026): o GeoServer do TerraBrasilis responde "502" em cerca de 40% das consultas,
   de forma aleatória e rápida (≈0,6 s), em qualquer camada, versão do WFS ou parâmetro; o site estático
   do TerraBrasilis responde sempre. A falha é do servidor do INPE, não da consulta nem do servidor-ponte.
   Agravante: a ponte guardava por 1 hora qualquer resposta, inclusive o 502, e as novas tentativas do app
   pediam o mesmo endereço e recebiam o mesmo erro guardado (a mesma URL falhava sempre; variando, respondia).
   Por isso: várias tentativas com espera crescente, dois endereços oficiais do mesmo serviço, paginação
   (sem o corte silencioso em 2.000 polígonos), registros sem repetição (uuid) e cópia da última
   consulta válida guardada no aparelho — mostrada só como "última consulta válida", nunca como atual. */
'use strict';

const TB_GEO = 'https://terrabrasilis.dpi.inpe.br/geoserver';
// Medido em 17/12: ~50% das consultas novas dão 502, independente de ritmo ou paralelismo, e as falhas vêm em
// rajadas de até ~10–20 s. 8 tentativas com espera crescente cobrindo ~45 s.
const TB_ESPERAS = [1000, 2000, 3000, 5000, 8000, 10000, 15000];
const TB_REPETE = s => s === 0 || s === 429 || (s >= 500 && s <= 504) || (s >= 520 && s <= 530);

// Biomas e camadas oficiais do PRODES no TerraBrasilis
const PRODES_BIOMAS = [
  { k: 'amz', ws: 'prodes-legal-amz', nome: 'Amazônia Legal', acumulado: 'accumulated_deforestation_2007', anoAcum: 2007 },
  { k: 'cer', ws: 'prodes-cerrado-nb', nome: 'Cerrado', acumulado: 'accumulated_deforestation_2000', anoAcum: 2000 },
];
const PRODES_TIPOS = {
  incremento: { camada: () => 'yearly_deforestation', nome: 'incremento anual' },
  residuo: { camada: () => 'residual', nome: 'resíduo (desmatamento de anos anteriores identificado depois)' },
  acumulado: { camada: B => B.acumulado, nome: 'desmatamento acumulado' },
};
const PRODES_CAMPOS = 'geom,uuid,year,image_date,class_name,main_class,pub_date,state';

const tbEspera = ms => new Promise(r => setTimeout(r, ms * (0.85 + Math.random() * 0.3)));

// Uma tentativa: direto do navegador se o órgão aceitar; senão pelo servidor-ponte.
async function tbUmaVez(url) {
  const host = new URL(url).hostname;
  if (!diretoBloqueado.has(host)) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 45000);
      const r = await fetch(url, { signal: ctl.signal }); clearTimeout(t);
      return { status: r.status, texto: r.ok ? await r.text() : '' };
    } catch (e) { diretoBloqueado.add(host); }
  }
  if (!CONF.proxy) return { status: 0, texto: '', erro: 'esta base não aceita consulta direta do navegador. Configure o servidor-ponte em ⚙ Configurações.' };
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
    const r = await fetch(viaPonte(url), { signal: ctl.signal }); clearTimeout(t);
    return { status: r.status, texto: r.ok ? await r.text() : '' };
  } catch (e) { return { status: 0, texto: '', erro: e.name === 'AbortError' ? 'sem resposta em 60 s' : 'falha de rede' }; }
}

// Várias tentativas com espera crescente, alternando entre endereços oficiais equivalentes.
// Devolve { texto, tentativas: [{ n, status, ms }] }; em falha lança erro com .tentativas e .status.
async function tbBuscar(urls) {
  const tentativas = [];
  for (let i = 0; i <= TB_ESPERAS.length; i++) {
    // A partir da 2ª tentativa o endereço ganha um marcador ignorado pelo GeoServer, para não receber de novo
    // um erro guardado em cache no caminho (a ponte antiga guardava até o 502 por 1 hora).
    const url = urls[i % urls.length] + (i ? `&_tentativa=${i}${Date.now() % 100000}` : ''), t0 = Date.now();
    const r = await tbUmaVez(url);
    tentativas.push({ n: i + 1, status: r.status, ms: Date.now() - t0 });
    if (r.status === 200) {
      const t = r.texto.trim();
      if (t.startsWith('<') && /ServiceException|ExceptionReport/i.test(t)) {
        const e = new Error('o serviço recusou a consulta (parâmetro inválido)'); e.tentativas = tentativas; e.status = 400; throw e;
      }
      return { texto: t, tentativas };
    }
    if (r.erro && r.status === 0 && !CONF.proxy) { const e = new Error(r.erro); e.tentativas = tentativas; e.status = 0; throw e; }
    if (!TB_REPETE(r.status) || i === TB_ESPERAS.length) break;
    await tbEspera(TB_ESPERAS[i]);
  }
  const ult = tentativas[tentativas.length - 1].status;
  const e = new Error(`serviço indisponível (${ult ? 'HTTP ' + ult : 'sem resposta'} em ${tentativas.length} tentativa${tentativas.length > 1 ? 's' : ''})`);
  e.tentativas = tentativas; e.status = ult; throw e;
}

// Endereços oficiais equivalentes para a mesma camada (por espaço de trabalho e geral)
function tbUrls(ws, camada, params) {
  const q = `service=WFS&version=1.0.0&request=GetFeature&typeName=${ws}:${camada}&outputFormat=application/json&srsName=EPSG:4326&${params}`;
  return [`${TB_GEO}/${ws}/ows?${q}`, `${TB_GEO}/ows?${q}`];
}

/* Lê uma camada inteira dentro do retângulo, com paginação e sem registros repetidos.
   op: { campos, ordem (campo para paginar), pagina, maxPaginas } */
async function tbCamada(ws, camada, b, op = {}) {
  const pagina = op.pagina || 1000, maxPag = op.maxPaginas || 10;
  const vistos = new Set(), features = [], tentativas = [];
  let total = null, truncado = false;
  for (let p = 0; p < maxPag; p++) {
    const params = `bbox=${bboxStr(b)}&maxFeatures=${pagina}` + (op.campos ? `&propertyName=${op.campos}` : '') +
      (op.ordem ? `&sortBy=${op.ordem}&startIndex=${p * pagina}` : '');
    const r = await tbBuscar(tbUrls(ws, camada, params));
    tentativas.push(...r.tentativas.map(t => ({ ...t, pagina: p + 1 })));
    let fc;
    try { fc = JSON.parse(r.texto); } catch (e) { const er = new Error('resposta inesperada do serviço'); er.tentativas = tentativas; throw er; }
    if (fc.totalFeatures != null && !Number.isNaN(+fc.totalFeatures)) total = +fc.totalFeatures;
    const fs = (fc.features || []).filter(f => f && f.geometry);
    for (const f of fs) {
      fixAxis(f);
      const k = (f.properties && f.properties.uuid) || f.id || JSON.stringify(f.geometry.coordinates).slice(0, 300);
      if (vistos.has(k)) continue;
      vistos.add(k); features.push(f);
    }
    const lidos = (fc.features || []).length;
    if (!op.ordem || lidos < pagina || (total != null && (p + 1) * pagina >= total)) break;
    if (p === maxPag - 1) truncado = true;
  }
  return { features, total: total != null ? total : features.length, truncado, tentativas };
}

// ---------- Cópia local da última consulta válida (IndexedDB) ----------
const TB_CACHE = (() => {
  let dbp = null;
  const abrir = () => dbp || (dbp = new Promise((ok, falha) => {
    if (!window.indexedDB) return falha(new Error('sem IndexedDB'));
    const rq = indexedDB.open('agrosat-tb', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('camadas');
    rq.onsuccess = () => ok(rq.result); rq.onerror = () => falha(rq.error);
  }));
  const op = (modo, fn) => abrir().then(db => new Promise((ok, falha) => {
    const tx = db.transaction('camadas', modo), st = tx.objectStore('camadas'), rq = fn(st);
    tx.oncomplete = () => ok(rq && rq.result); tx.onerror = () => falha(tx.error);
  }));
  const chave = (ws, camada, b) => `${ws}:${camada}:${b.map(v => v.toFixed(5)).join(',')}`;
  return {
    chave,
    async salvar(k, v) { try { await op('readwrite', st => st.put(v, k)); } catch (e) { console.warn('cópia local', e.message); } },
    async ler(k) { try { return (await op('readonly', st => st.get(k))) || null; } catch (e) { return null; } },
  };
})();

// Ano mais recente e data de publicação de cada bioma (uma vez por sessão)
const TB_META = {};
async function prodesMeta(B) {
  if (TB_META[B.k]) return TB_META[B.k];
  return (TB_META[B.k] = (async () => {
    const q = `service=WFS&version=2.0.0&request=GetFeature&typeNames=${B.ws}:yearly_deforestation&outputFormat=application/json&count=1&sortBy=year+D&propertyName=year,image_date,pub_date`;
    const r = await tbBuscar([`${TB_GEO}/${B.ws}/ows?${q}`, `${TB_GEO}/ows?${q}`]);
    const p = ((JSON.parse(r.texto).features || [])[0] || {}).properties || {};
    return { ultimoAno: +p.year || null, publicado: pubData(p.pub_date) };
  })().catch(e => { delete TB_META[B.k]; return { ultimoAno: null, publicado: null, erro: e.message }; }));
}
const pubData = v => { const s = String(v || ''); return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : (s.slice(0, 10) || null); };

/* PRODES na área: incrementos anuais, resíduo e desmatamento acumulado, Amazônia Legal e Cerrado.
   Nunca lança erro: devolve a lista (só dados consultados agora) com ._prodes = situação de cada camada,
   origem, datas e, para camadas que falharam, a última consulta válida guardada no aparelho (separada). */
// O AgroSat consulta o PRODES da Amazônia Legal e do Cerrado. Fora deles, lista vazia NÃO quer dizer "sem desmatamento".
const UF_AMZ_LEGAL = ['AC', 'AM', 'AP', 'MT', 'PA', 'RO', 'RR', 'TO'];
async function prodesCobertura(b, uf) {
  const lon = (b[0] + b[2]) / 2, lat = (b[1] + b[3]) / 2; uf = String(uf || '').toUpperCase();
  if (UF_AMZ_LEGAL.includes(uf) || (uf === 'MA' && lon < -44)) return { ok: true, bioma: null };
  let bioma = null;
  try { bioma = await Promise.race([biomaNoPonto(lon, lat), new Promise(r => setTimeout(() => r(null), 12000))]); } catch (e) { console.warn('bioma', e.message); }
  return { ok: bioma === 'Amazônia' || bioma === 'Cerrado', bioma };
}
const prodesSemCoberturaTxt = c => `<b>Desmatamento não verificado nesta área.</b> ${c.bioma ? `Ela fica no bioma ${c.bioma}, e o` : 'Não consegui confirmar o bioma, e o'} AgroSat consulta o PRODES só na Amazônia Legal e no Cerrado. Consulte o TerraBrasilis (INPE) antes de concluir que não há desmatamento.`;
async function prodesNaArea(b, uf) {
  const agora = new Date().toISOString();
  const cobertura = prodesCobertura(b, uf);
  // Cópia diária da base própria do AgroSat (Cloudflare R2): usada só nas camadas que o INPE não respondeu agora
  let basePromessa = null;
  const daBase = () => basePromessa || (basePromessa = (typeof BASEP !== 'undefined' ? BASEP.naArea(uf || 'MA', 'prodes', b) : Promise.reject(new Error('sem base própria'))));
  const metas = {};
  const tarefas = [];
  for (const B of PRODES_BIOMAS) {
    metas[B.k] = Promise.race([prodesMeta(B), new Promise(r => setTimeout(() => r({ ultimoAno: null, publicado: null, erro: 'o INPE demorou para responder' }), 15000))]);
    for (const [tipo, T] of Object.entries(PRODES_TIPOS)) tarefas.push({ B, tipo, camada: T.camada(B) });
  }
  const camadas = await Promise.all(tarefas.map(async ({ B, tipo, camada }) => {
    const info = { bioma: B.nome, biomaK: B.k, tipo, camada: `${B.ws}:${camada}`, fonte: `INPE / TerraBrasilis — ${B.ws}:${camada}`, consultado_em: agora };
    const chave = TB_CACHE.chave(B.ws, camada, b);
    const usarBase = async motivo => {
      const bs = await daBase(), T = bs._baseT || {};
      const fs = bs.filter(f => f.properties._tipo === tipo && f.properties._bioma === B.nome).map(f => ({ type: 'Feature', geometry: f.geometry, properties: { ...f.properties } }));
      const pubs = fs.map(f => pubData(f.properties.pub_date)).filter(Boolean).sort();
      return Object.assign(info, { situacao: 'base', origem: 'base própria do AgroSat', erro_ao_vivo: motivo, features: fs, total: fs.length, truncado: false, tentativas: [],
        publicado: pubs[pubs.length - 1] || null, base_copiada: T.baixado || null });
    };
    try {
      const pv = tbCamada(B.ws, camada, b, { campos: PRODES_CAMPOS, ordem: 'uuid' }); pv.catch(() => { });
      // INPE lento: depois de alguns segundos usa a cópia diária (incremento e resíduo) e o relatório segue
      if (tipo !== 'acumulado' && typeof CORRIDA_MS !== 'undefined') {
        const t = await Promise.race([pv.then(() => 'vivo', () => 'erro'), new Promise(r => setTimeout(() => r('tempo'), CORRIDA_MS + 1000))]);
        if (t === 'tempo') { try { return await usarBase('o INPE demorou para responder'); } catch (e2) { console.warn('PRODES na base própria:', e2.message); } }
      }
      // desmatamento antigo (acumulado) não está na cópia: espera no máximo 15 s; depois usa a última consulta salva, se houver
      const r = tipo === 'acumulado' && typeof CORRIDA_MS !== 'undefined'
        ? await Promise.race([pv, new Promise((_, rej) => setTimeout(() => rej(new Error('o INPE demorou mais de 15 s')), 15000))])
        : await pv;
      r.features.forEach(f => { f.properties._tipo = tipo; f.properties._bioma = B.nome; f.properties._fonte = B.nome; });
      const pubs = r.features.map(f => pubData(f.properties.pub_date)).filter(Boolean).sort();
      Object.assign(info, { situacao: 'ao_vivo', origem: 'consulta ao vivo', features: r.features, total: r.total, truncado: r.truncado, tentativas: r.tentativas, publicado: pubs[pubs.length - 1] || null });
      TB_CACHE.salvar(chave, { salvo_em: agora, publicado: info.publicado, total: r.total, features: r.features.map(f => ({ type: 'Feature', geometry: f.geometry, properties: f.properties })) });
    } catch (e) {
      if (tipo !== 'acumulado') {
        try {
          const bs = await daBase(), T = bs._baseT || {};
          const fs = bs.filter(f => f.properties._tipo === tipo && f.properties._bioma === B.nome).map(f => ({ type: 'Feature', geometry: f.geometry, properties: { ...f.properties } }));
          const pubs = fs.map(f => pubData(f.properties.pub_date)).filter(Boolean).sort();
          Object.assign(info, { situacao: 'base', origem: 'base própria do AgroSat', erro_ao_vivo: e.message, features: fs, total: fs.length, truncado: false, tentativas: e.tentativas || [],
            publicado: pubs[pubs.length - 1] || null, base_copiada: T.baixado || null });
          return info;
        } catch (e2) { console.warn('PRODES na base própria:', e2.message); }
      }
      const c = await TB_CACHE.ler(chave);
      Object.assign(info, { situacao: 'falhou', origem: 'não consultado', erro: e.message, status: e.status, tentativas: e.tentativas || [], features: [],
        copia: c ? { salvo_em: c.salvo_em, publicado: c.publicado, features: c.features } : null });
    }
    return info;
  }));
  const meta = {};
  for (const B of PRODES_BIOMAS) meta[B.k] = await metas[B.k];   // no máximo 15 s (ver acima)
  const inc = camadas.filter(c => c.tipo === 'incremento');
  const incOk = inc.filter(c => c.situacao === 'ao_vivo' || c.situacao === 'base');
  const situacao = !incOk.length ? 'indisponivel' : camadas.some(c => c.situacao !== 'ao_vivo') ? 'parcial' : 'ok';
  const out = camadas.flatMap(c => c.features);
  out._prodes = {
    situacao, consultado_em: agora, meta, cobertura: await cobertura,
    camadas: camadas.map(({ features, copia, ...c }) => ({ ...c, registros: features.length, tem_copia: !!copia, copia_de: copia ? copia.salvo_em : null, copia_publicada: copia ? copia.publicado : null })),
    // Última consulta válida, só das camadas que falharam agora. Não entra nos números atuais.
    copia: camadas.filter(c => c.copia).map(c => ({ bioma: c.bioma, tipo: c.tipo, salvo_em: c.copia.salvo_em, publicado: c.copia.publicado, features: c.copia.features })),
  };
  return out;
}

/* Cruzamento espacial com o limite da propriedade (e, opcional, com o CAR).
   Diferencia: desmatamento acumulado (até 2000/2007), incrementos anuais por ano, o incremento mais recente
   publicado (novo) e o resíduo. Áreas por união (sem contar duas vezes polígonos sobrepostos). */
function prodesAnalise(F, feats, info, carF) {
  const areaHa = turf.area(F) / 1e4;
  const inter = (a, f) => { try { const i = turf.intersect(a, f); return i && turf.area(i) > 0 ? i : null; } catch (e) { return null; } };
  const uniao = gs => { let u = null; for (const g of gs) { if (!g) continue; try { u = u ? turf.union(u, g) : g; } catch (e) { } } return u; };
  const haDe = g => g ? turf.area(g) / 1e4 : 0;
  const meta = (info && info.meta) || {};
  const anoDe = p => { let a = +(p.year || p.ano); if (!a) { const m = String(p.class_name || '').match(/(19|20)\d\d/); a = m ? +m[0] : NaN; } return a; };
  const fb = turf.bbox(F);
  const rows = [];
  for (const ft of feats) {
    const bb = turf.bbox(ft);
    if (bb[0] > fb[2] || bb[2] < fb[0] || bb[1] > fb[3] || bb[3] < fb[1]) continue;
    const i = inter(F, ft); if (!i) continue;
    const ha = haDe(i); if (ha < 0.01) continue;
    const p = ft.properties || {}, bk = p._bioma === 'Cerrado' ? 'cer' : 'amz';
    const ano = p._tipo === 'acumulado' ? (bk === 'cer' ? 2000 : 2007) : anoDe(p);
    rows.push({ ft, inter: i, ha, pct: ha / areaHa * 100, tipo: p._tipo || 'incremento', bioma: p._bioma || '', bk, ano, data_imagem: p.image_date || null, uuid: p.uuid || null,
      novo: p._tipo === 'incremento' && meta[bk] && meta[bk].ultimoAno != null && ano === meta[bk].ultimoAno });
  }
  const grupo = tipo => rows.filter(r => r.tipo === tipo);
  const porAno = rs => { const o = {}; rs.forEach(r => { const k = Number.isNaN(r.ano) ? 'sem ano' : String(r.ano); o[k] = (o[k] || 0) + r.ha; }); return o; };
  const inc = grupo('incremento'), res = grupo('residuo'), acu = grupo('acumulado');
  const uTot = uniao(rows.map(r => r.inter)), uInc = uniao(inc.map(r => r.inter)), uPos = uniao(inc.filter(r => r.ano >= 2009).map(r => r.inter));
  const novos = inc.filter(r => r.novo), uNovo = uniao(novos.map(r => r.inter));
  const out = {
    areaHa,
    totalHa: haDe(uTot), totalPct: haDe(uTot) / areaHa * 100,
    acumulado: { ha: haDe(uniao(acu.map(r => r.inter))), poligonos: acu.length, ate: [...new Set(acu.map(r => r.ano))].sort() },
    incremento: { ha: haDe(uInc), porAno: porAno(inc), pos2008Ha: haDe(uPos), poligonos: inc.length },
    residuo: { ha: haDe(uniao(res.map(r => r.inter))), porAno: porAno(res), poligonos: res.length },
    novo: { ha: haDe(uNovo), poligonos: novos.length, ano: Object.values(meta).map(m => m && m.ultimoAno).filter(Boolean).sort().pop() || null },
    dentroCarHa: carF && uTot ? haDe(inter(carF, uTot)) : null,
    rows,
  };
  out.incremento.pos2008Pct = out.incremento.pos2008Ha / areaHa * 100;
  return out;
}

// Texto da situação das camadas (origem, data de publicação, tentativas)
function prodesSituacaoTexto(info) {
  if (!info) return '';
  const ok = info.camadas.filter(c => c.situacao === 'ao_vivo'), base = info.camadas.filter(c => c.situacao === 'base'), falhas = info.camadas.filter(c => c.situacao !== 'ao_vivo' && c.situacao !== 'base');
  const pubs = [...new Set(ok.map(c => c.publicado).filter(Boolean))].sort();
  const partes = [];
  if (ok.length) partes.push(`Consulta ao vivo ao TerraBrasilis (INPE) em ${dBR(info.consultado_em)}${pubs.length ? `; dados publicados pelo INPE em ${pubs.map(dBR).join(', ')}` : ''}.`);
  const metaTxt = PRODES_BIOMAS.map(B => info.meta[B.k] && info.meta[B.k].ultimoAno ? `${B.nome}: até ${info.meta[B.k].ultimoAno}` : null).filter(Boolean);
  if (metaTxt.length) partes.push(`Ano PRODES mais recente disponível — ${metaTxt.join('; ')}.`);
  if (base.length) { const d = [...new Set(base.map(c => c.base_copiada).filter(Boolean))].map(x => dBR(x.slice(0, 10))); partes.push(`O INPE não respondeu agora; para ${base.map(c => `${PRODES_TIPOS[c.tipo].nome} (${c.bioma})`).join(', ')} usei a base própria do AgroSat${d.length ? `, cópia de ${d.join(', ')}` : ''}. O que o INPE publicou depois disso pode não aparecer.`); }
  if (falhas.length) partes.push(`Não consultado — indisponibilidade do serviço: ${falhas.map(c => `${PRODES_TIPOS[c.tipo].nome} (${c.bioma}; ${c.erro})`).join('; ')}.`);
  return partes.join(' ');
}
