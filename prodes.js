/* AgroSat — PRODES Brasil (INPE): supressão da vegetação nativa em TODOS os biomas, pixel a pixel, com o ano da supressão.
   Serve de base substituta para a "vegetação nativa em 2008" (marco do Código Florestal) e para anos antigos de uso do solo
   quando o MapBiomas está fora do ar e o TerraClass não cobre a área (TerraClass 2008 só mapeou o bioma Amazônia).
   Leitura: GeoServer público do TerraBrasilis. O valor de cada pixel vem do GeoTIFF (WCS), e o significado de cada valor
   vem da legenda oficial do próprio servidor (GetLegendGraphic), sem tabela fixa no código. */
'use strict';
(function () {
  const BASE = 'https://terrabrasilis.dpi.inpe.br/geoserver';
  const CAMADA = 'prodes-brasil-nb:prodes_brasil', COV2 = 'prodes-brasil-nb__prodes_brasil';
  const CIT_PRODES = 'PRODES Brasil (INPE, 30 m)';
  const semAcento = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  async function baixar(url, tipo) {
    let erro = null;
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 45000);
      const r = await fetch(url, { signal: ctl.signal }); clearTimeout(t);
      if (r.ok) return tipo === 'json' ? await r.json() : await r.arrayBuffer();
      erro = new Error(`o servidor do INPE respondeu ${r.status}`);
    } catch (e) { erro = e; }
    if (typeof CONF !== 'undefined' && CONF.proxy) {
      let r;
      for (let i = 0; i < 2; i++) {
        try { r = await fetch(`${CONF.proxy}/?url=${encodeURIComponent(url)}`); } catch (e) { r = null; }
        if (r && (r.ok || ![502, 503, 504, 524].includes(r.status))) break;
        await new Promise(res => setTimeout(res, 5000));
      }
      if (!r) throw new Error('o servidor do INPE (TerraBrasilis) não respondeu');
      if (r.ok) return tipo === 'json' ? await r.json() : await r.arrayBuffer();
      throw new Error(`o servidor do INPE (TerraBrasilis) respondeu ${r.status}${[502, 503, 504, 524].includes(r.status) ? ' (fora do ar ou sobrecarregado; tente mais tarde)' : ''}`);
    }
    throw erro || new Error('o servidor do INPE não respondeu');
  }

  // significado de um rótulo da legenda para um ano de referência:
  // 'nat' (era vegetação nativa no ano), 'conv' (já suprimida até o ano), 'agua', 'nuvem' ou null (desconhecido)
  function anoDoRotulo(label) {
    const t = semAcento(label), m = t.match(/(19[89]\d|20[0-4]\d)/);
    if (!m) return null;
    if (/^\s*[dr]\s*\d{4}|desmat|supress|residu|^d|^r/.test(t)) return +m[1];
    return null;
  }
  function sentido(label, ano) {
    const t = semAcento(label);
    if (/nuvem|nao observ|sem dado/.test(t)) return 'nuvem';
    if (/hidrograf|agua|\brio\b|lago|reservat/.test(t)) return 'agua';
    const a = anoDoRotulo(label);
    if (a) return a > ano ? 'nat' : 'conv';
    if (/desmat|supress|deforest|residu|outros|others/.test(t)) return null;   // supressão sem ano: não dá para saber se foi antes ou depois
    if (/nao floresta|vegetacao|floresta|natural|nativ|remanesc/.test(t)) return 'nat';
    return null;
  }

  // legenda oficial: { valor -> rótulo }
  let legP = null;
  function legenda() {
    if (!legP) legP = (async () => {
      const url = `${BASE}/wms?service=WMS&version=1.1.1&request=GetLegendGraphic&format=application/json&layer=${CAMADA}`;
      const j = await baixar(url, 'json'), mapa = new Map();
      (function andar(o) {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) { o.forEach(andar); return; }
        if (o.quantity !== undefined && (o.label !== undefined || o.color)) { mapa.set(+o.quantity, String(o.label !== undefined ? o.label : o.quantity)); return; }
        Object.values(o).forEach(andar);
      })(j);
      if (!mapa.size) throw new Error('a legenda do PRODES Brasil veio vazia');
      return mapa;
    })();
    legP.catch(() => { legP = null; });
    return legP;
  }

  // recorte do mapa na grade do imóvel: tenta WCS 1.0.0 (já na grade) e depois WCS 2.0.1 (recorte nativo, amostrado por coordenada)
  async function lerValores(g) {
    const [x0, y0, x1, y1] = g.bbox, N = g.W * g.H, erros = [];
    try {
      const url = `${BASE}/wcs?service=WCS&version=1.0.0&request=GetCoverage&coverage=${CAMADA}&crs=EPSG:4326&bbox=${x0},${y0},${x1},${y1}&width=${g.W}&height=${g.H}&format=GeoTIFF&interpolation=nearest%20neighbor`;
      const t = await GeoTIFF.fromArrayBuffer(await baixar(url, 'buf')), img = await t.getImage();
      if (img.getWidth() === g.W && img.getHeight() === g.H) { const [v] = await img.readRasters({ samples: [0] }); if (v && v.length === N) return v; }
      erros.push('WCS 1.0.0 veio com tamanho diferente');
    } catch (e) { erros.push('WCS 1.0.0: ' + e.message); }
    try {
      const m = 0.002;
      const url = `${BASE}/wcs?service=WCS&version=2.0.1&request=GetCoverage&coverageId=${COV2}&subset=Long(${x0 - m},${x1 + m})&subset=Lat(${y0 - m},${y1 + m})&format=image/tiff`;
      const t = await GeoTIFF.fromArrayBuffer(await baixar(url, 'buf')), img = await t.getImage();
      const [v] = await img.readRasters({ samples: [0] }), W2 = img.getWidth(), H2 = img.getHeight();
      const ib = img.getBoundingBox(), sx = (ib[2] - ib[0]) / W2, sy = (ib[3] - ib[1]) / H2;
      const out = new Float64Array(N).fill(NaN);
      for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) {
        const x = x0 + (i + 0.5) * g.res, y = y1 - (j + 0.5) * g.res;
        const ii = Math.floor((x - ib[0]) / sx), jj = Math.floor((ib[3] - y) / sy);
        if (ii >= 0 && jj >= 0 && ii < W2 && jj < H2) out[j * g.W + i] = v[jj * W2 + ii];
      }
      return out;
    } catch (e) { erros.push('WCS 2.0.1: ' + e.message); }
    throw new Error('não consegui ler o mapa do PRODES Brasil (' + erros.join(' · ') + ')');
  }

  const cache = new Map();
  async function lerProdes(ano) {
    const f = farm();
    if (ano < 2000) throw new Error('o PRODES Brasil começa em 2000');
    const k = `${f.id}|${ano}`; if (cache.has(k)) return cache.get(k);
    const g = grid(f.polys, 4326, 30 / 111320);
    const [leg, v] = await Promise.all([legenda(), lerValores(g)]);
    const cod = new Uint8Array(g.W * g.H), desconhecidos = new Map();
    let n = 0, dentro = 0, nuvem = 0, conv = 0;
    for (let i = 0; i < cod.length; i++) {
      if (!g.mask[i]) continue; dentro++;
      const val = v[i]; if (!Number.isFinite(val)) continue;
      const lab = leg.get(val);
      if (lab === undefined) { desconhecidos.set(val, (desconhecidos.get(val) || 0) + 1); continue; }
      const s = sentido(lab, ano);
      if (s === 'nat') cod[i] = /nao floresta/.test(semAcento(lab)) ? 12 : 3;
      else if (s === 'conv') { cod[i] = 104; conv++; }
      else if (s === 'agua') cod[i] = 33;
      else if (s === 'nuvem') { cod[i] = 27; nuvem++; }
      else { desconhecidos.set(val, (desconhecidos.get(val) || 0) + 1); continue; }
      n++;
    }
    if (desconhecidos.size) console.warn('PRODES Brasil: valores sem rótulo reconhecido', [...desconhecidos].map(([a, b]) => `${a}=${leg.get(a) || '?'} (${b} px)`).join(', '));
    if (!n) throw new Error('o PRODES Brasil veio sem dados reconhecíveis nesta área');
    const cobre = (n - nuvem) / Math.max(1, dentro);
    const out = {
      g, cod, ano, colK: 'alt', alt: true, fonte: 'prodes', cobre,
      c: { nome: '30 m', res: 30, cit: CIT_PRODES, anos: [2000, ano] },
      nota: `Fonte: ${CIT_PRODES}, mapa oficial de supressão da vegetação nativa em todos os biomas. Mostra o que ainda era vegetação nativa em ${ano} e o que já tinha sido suprimido até ${ano}; não separa pasto de lavoura nas áreas abertas.` + (cobre < 0.9 ? ` Só ${Math.round(cobre * 100)}% da área tem leitura (o restante estava sob nuvem ou sem classe).` : ''),
    };
    cache.set(k, out); return out;
  }

  window.PRODES_BR = lerProdes;
  window.CIT_PRODES = CIT_PRODES;
  window.PRODES_SENTIDO = sentido;   // exposto para teste
})();
