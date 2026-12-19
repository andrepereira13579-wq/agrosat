/* AgroSat — tendência do vigor ao longo dos anos (Sentinel-2, 10 m).
   Para cada ano pega o pico do NDVI nas águas (jan a mai) e ajusta uma reta por pixel.
   Mostra onde o vigor vem caindo, estável ou subindo. É ALERTA DE MUDANÇA, não diagnóstico de degradação:
   ano seco, pastejo pesado, reforma ou queimada também derrubam o pico. Ideia adaptada do método de
   "degradation slope" do projeto geoskill-pasture-quality-assessment (licença MIT), reescrita aqui. */
'use strict';

const TEND = [
  [1, 'Vigor caindo (alerta)', '#d64a3b'],
  [2, 'Estável', '#e9d98a'],
  [3, 'Vigor subindo', '#2f9e4f'],
  [4, 'Sem vegetação nos picos', '#8a8a8a'],
  [5, 'Dados insuficientes', '#c9c9c9'],
];
const TEND_LIM = { inclinacao: 0.02, semVeg: 0.30, minAnos: 4 };   // NDVI por ano; pico abaixo de 0,30 em todos os anos = sem vegetação

// reta por mínimos quadrados só com os anos que têm valor (x = ano)
function inclinacao(xs, ys) {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < xs.length; i++) { const y = ys[i]; if (Number.isNaN(y)) continue; const x = xs[i]; n++; sx += x; sy += y; sxx += x * x; sxy += x * y; }
  if (n < 2) return { b: NaN, n };
  const den = n * sxx - sx * sx; if (!den) return { b: NaN, n };
  return { b: (n * sxy - sx * sy) / den, n };
}

async function chuvaAguas(f, anos) {
  try {
    const c = turf.centroid(farmFeature(f)).geometry.coordinates;
    const ini = `${anos[0]}-01-01`, ult = anos[anos.length - 1], lim = isoDay(new Date(Date.now() - 6 * 864e5));
    const fim = `${ult}-05-31` < lim ? `${ult}-05-31` : lim;
    const r = await fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${c[1].toFixed(4)}&longitude=${c[0].toFixed(4)}&start_date=${ini}&end_date=${fim}&daily=precipitation_sum&timezone=auto`);
    if (!r.ok) return {};
    const d = (await r.json()).daily, out = {};
    d.time.forEach((t, i) => { const a = +t.slice(0, 4), m = +t.slice(5, 7); if (m <= 5) out[a] = (out[a] || 0) + (d.precipitation_sum[i] || 0); });
    return out;
  } catch (e) { return {}; }
}

async function calcularTendencia(f, nAnos, aviso) {
  const hoje = new Date(), ultimo = hoje.getMonth() >= 5 ? hoje.getFullYear() : hoje.getFullYear() - 1;   // o ano só entra depois que as águas (jan–mai) acabaram
  const anos = []; for (let a = ultimo - nAnos + 1; a <= ultimo; a++) if (a >= 2018) anos.push(a);
  let g = null; const picos = [], usados = [];
  for (const a of anos) {
    try {
      const s = await serieNDVI(f, new Date(`${a}-01-01T00:00:00Z`), new Date(`${a}-05-31T23:59:59Z`), 2, 8, aviso, `Águas de ${a}`);
      if (!g) g = s.g;
      if (s.g !== g || s.camadas.length < 2) continue;
      const N = g.W * g.H, P = percentis(s.camadas, N, g.mask);
      for (let k = 0; k < N; k++) if (P.n[k] < 2) P.p90[k] = NaN;
      picos.push(P.p90); usados.push({ ano: a, n: s.camadas.length });
    } catch (e) { console.warn('ano', a, e.message); }
  }
  if (usados.length < TEND_LIM.minAnos) throw new Error(`só ${usados.length} período(s) das águas com imagem limpa; preciso de pelo menos ${TEND_LIM.minAnos}`);
  aviso && aviso('Calculando a tendência…');
  const N = g.W * g.H, xs = usados.map(u => u.ano), cls = new Uint8Array(N), b = new Float32Array(N).fill(NaN);
  const y = new Float32Array(xs.length);
  for (let k = 0; k < N; k++) {
    if (!g.mask[k]) continue;
    let max = -1; for (let i = 0; i < xs.length; i++) { y[i] = picos[i][k]; if (y[i] > max) max = y[i]; }
    const r = inclinacao(xs, y);
    if (r.n < TEND_LIM.minAnos) { cls[k] = 5; continue; }
    if (max < TEND_LIM.semVeg) { cls[k] = 4; continue; }
    b[k] = r.b;
    cls[k] = r.b <= -TEND_LIM.inclinacao ? 1 : r.b >= TEND_LIM.inclinacao ? 3 : 2;
  }
  const limpo = maioria(cls, g);
  const pxHa = g.res * g.res / 1e4, cont = new Array(6).fill(0), nd = (f.divs || []).length;
  const porDiv = Array.from({ length: nd }, () => ({ c: new Array(6).fill(0), sb: 0, nb: 0 }));
  for (let k = 0; k < N; k++) {
    if (!limpo[k]) continue; cont[limpo[k]]++;
    if (g.div && g.div[k]) { const d = porDiv[g.div[k] - 1]; d.c[limpo[k]]++; if (!Number.isNaN(b[k])) { d.sb += b[k]; d.nb++; } }
  }
  const tot = cont.reduce((s, v) => s + v, 0) || 1;
  const classes = TEND.map(([k, nome, cor]) => ({ k, nome, cor, ha: cont[k] * pxHa, pct: cont[k] / tot * 100 }));
  // média do pico por ano na fazenda (para o gráfico)
  const medias = usados.map((u, i) => { let s = 0, n = 0; const p = picos[i]; for (let k = 0; k < N; k++) if (g.mask[k] && !Number.isNaN(p[k])) { s += p[k]; n++; } return { ano: u.ano, ndvi: n ? s / n : NaN, cenas: u.n }; });
  const divs = (f.divs || []).map((d, i) => { const t = porDiv[i].c.reduce((s, v) => s + v, 0) || 1; return { nome: d.nome || d.name || `Divisão ${i + 1}`, ha: t * pxHa, caindo: porDiv[i].c[1] / t * 100, b: porDiv[i].nb ? porDiv[i].sb / porDiv[i].nb : NaN }; });
  aviso && aviso('Buscando a chuva de cada ano…');
  const chuva = await chuvaAguas(f, xs);
  const out = { g, cls: limpo, classes, medias, divs, chuva, anos: xs, data: new Date().toISOString() };
  S.tendencia = out;
  return out;
}

function desenharTendencia(m) {
  const { g, cls } = m, cv = document.createElement('canvas'); cv.width = g.W; cv.height = g.H;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(g.W, g.H), d = img.data;
  const hx = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const C = {}; TEND.forEach(([k, , cor]) => C[k] = hx(cor));
  for (let i = 0; i < cls.length; i++) { if (!cls[i]) continue; const c = C[cls[i]], o = i * 4; d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 230; }
  ctx.putImageData(img, 0, 0); return cv.toDataURL('image/png');
}

// gráfico simples em SVG: pico do NDVI (linha) e chuva jan–mai (barras)
function graficoTendencia(m) {
  const W = 320, H = 150, pl = 34, pr = 34, pt = 10, pb = 22, n = m.medias.length;
  const x = i => pl + (n === 1 ? 0 : i * (W - pl - pr) / (n - 1));
  const vals = m.medias.map(v => v.ndvi).filter(v => !Number.isNaN(v));
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 0.05) * 10) / 10), hi = Math.min(1, Math.ceil((Math.max(...vals) + 0.05) * 10) / 10);
  const yN = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
  const chuvas = m.medias.map(v => m.chuva[v.ano]).filter(v => v > 0), cMax = chuvas.length ? Math.max(...chuvas) : 0;
  const bw = Math.max(8, (W - pl - pr) / Math.max(1, n) * 0.45);
  const barras = cMax ? m.medias.map((v, i) => { const c = m.chuva[v.ano]; if (!(c > 0)) return ''; const h = c / cMax * (H - pt - pb); return `<rect x="${x(i) - bw / 2}" y="${H - pb - h}" width="${bw}" height="${h}" fill="#6fa8dc" opacity=".45"><title>${v.ano}: ${fmt(c, 0)} mm</title></rect>`; }).join('') : '';
  const pts = m.medias.map((v, i) => Number.isNaN(v.ndvi) ? null : [x(i), yN(v.ndvi)]).filter(Boolean);
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto" role="img" aria-label="Pico do NDVI por ano">
    ${barras}
    <polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="#2f9e4f" stroke-width="2.5"/>
    ${pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="#2f9e4f"><title>${m.medias[i].ano}: NDVI ${fmt(m.medias[i].ndvi, 2)}</title></circle>`).join('')}
    ${m.medias.map((v, i) => `<text x="${x(i)}" y="${H - 6}" font-size="10" text-anchor="middle" fill="currentColor">${String(v.ano).slice(2)}</text>`).join('')}
    <text x="4" y="${yN(hi) + 4}" font-size="9" fill="#2f9e4f">${fmt(hi, 1)}</text><text x="4" y="${yN(lo)}" font-size="9" fill="#2f9e4f">${fmt(lo, 1)}</text>
    ${cMax ? `<text x="${W - 2}" y="${pt + 8}" font-size="9" text-anchor="end" fill="#3d85c6">${fmt(cMax, 0)} mm</text>` : ''}
  </svg>
  <p class="hint"><span style="color:#2f9e4f">●</span> pico do NDVI nas águas (média da fazenda) · <span style="color:#3d85c6">▮</span> chuva de jan a mai (Open-Meteo/ERA5)</p>`;
}

const NOTA_TENDENCIA = 'Para cada ano, o AgroSat pega o NDVI mais alto de cada ponto entre janeiro e maio (pico das águas, Sentinel-2 10 m, nuvens tiradas) e traça uma reta ao longo dos anos. "Vigor caindo" é queda de 0,02 ou mais de NDVI por ano. Isso é um ALERTA DE MUDANÇA para orientar a vistoria, não um laudo de degradação: ano seco, pastejo pesado na época das imagens, reforma, queimada ou troca de capim também derrubam o pico. Compare com a chuva de cada ano no gráfico e confirme em campo. NDVI mede verde, não quantidade de massa seca.';

(function () {
  const btn = $('tdvBtn'); if (!btn) return;
  const _ofc = window.onFarmChange;
  window.onFarmChange = f => { _ofc && _ofc(f); S.tendencia = null; $('tdvRes').hidden = true; $('tdvRes').innerHTML = ''; };
  btn.onclick = async () => {
    const f = farm(); if (!f) return;
    btn.disabled = true;
    try {
      const m = await calcularTendencia(f, +$('tdvAnos').value, t => busy(true, t));
      busy(false);
      const vis = m.classes.filter(c => c.pct >= 0.3);
      mostrarCamadaExtra(desenharTendencia(m), m.g.bounds, { titulo: `Tendência do vigor · águas ${m.anos[0]}–${m.anos[m.anos.length - 1]}`, itens: vis.map(c => ({ cor: c.cor, nome: c.nome, valor: fmt(c.pct, 0) + '%' })) });
      const sem = m.medias.filter(v => !Number.isNaN(v.ndvi)), d = sem.length > 1 ? sem[sem.length - 1].ndvi - sem[0].ndvi : NaN;
      const r = $('tdvRes'); r.hidden = false;
      r.innerHTML = `<h4>${esc(f.name)} · vigor nas águas, ${m.anos[0]} a ${m.anos[m.anos.length - 1]}</h4>
        <div class="kpis">
          <div class="kpi"><b>${fmt(m.classes[0].ha, m.classes[0].ha < 10 ? 2 : 1)} ha</b><span>vigor caindo (${fmt(m.classes[0].pct, 0)}%)</span></div>
          <div class="kpi"><b>${fmt(m.classes[2].ha, m.classes[2].ha < 10 ? 2 : 1)} ha</b><span>vigor subindo (${fmt(m.classes[2].pct, 0)}%)</span></div>
          <div class="kpi"><b>${Number.isFinite(d) ? (d >= 0 ? '+' : '−') + fmt(Math.abs(d), 2) : '—'}</b><span>pico médio, 1º ao último ano</span></div>
        </div>
        ${graficoTendencia(m)}
        ${barrasHTML(vis)}
        ${m.divs.length ? `<h4>Por divisão</h4>${tabelaHTML(['Divisão', 'ha', 'Vigor caindo', 'NDVI/ano'], m.divs.map(v => [esc(v.nome), fmt(v.ha, 1), fmt(v.caindo, 0) + '%', Number.isFinite(v.b) ? (v.b >= 0 ? '+' : '−') + fmt(Math.abs(v.b), 3) : '—']))}` : ''}
        ${tabelaHTML(['Ano', 'Imagens', 'Pico NDVI', 'Chuva jan–mai'], m.medias.map(v => [v.ano, v.cenas, fmt(v.ndvi, 2), m.chuva[v.ano] > 0 ? fmt(m.chuva[v.ano], 0) + ' mm' : '—']))}
        <p class="hint">${NOTA_TENDENCIA}</p>`;
    } catch (e) { busy(false); toast('Não consegui calcular a tendência: ' + e.message, 6000); }
    finally { btn.disabled = false; }
  };
})();
