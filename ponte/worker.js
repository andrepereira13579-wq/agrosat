/* AgroSat — servidor-ponte (Cloudflare Worker)
   Repassa consultas do app para as bases públicas do governo, que não aceitam
   chamadas diretas do navegador. Só repassa para os endereços da lista abaixo.

   Rotas:
     /?url=<endereço>                         repassa a consulta (GET)
     /focos?bbox=oeste,sul,leste,norte&dias=10  focos de queimada INPE dentro da área
     /saude                                   teste rápido ("ok")
     /base/<UF>/...json                       base própria (CAR, SIGEF, embargos) guardada no Cloudflare R2,
                                              gerada toda semana por ferramentas/base_propria.py
*/

const VERSAO_PONTE = 4;   // o app compara com a sua cópia e avisa quando a ponte precisa ser atualizada
const PERMITIDOS = [
  'geoserver.car.gov.br',          // CAR / SICAR
  'acervofundiario.incra.gov.br',  // SIGEF / INCRA
  'siscom.ibama.gov.br',           // Embargos IBAMA
  'terrabrasilis.dpi.inpe.br',     // PRODES / INPE
  'dataserver-coids.inpe.br',      // Queimadas / INPE
  'pamgia.ibama.gov.br',           // Embargos IBAMA (ArcGIS)
  'geo.infrasa.gov.br',            // SIGEF nacional (ArcGIS, Infra S.A.)
  'cmr.funai.gov.br',              // Terras indígenas, quilombolas, assentamentos, UCs (FUNAI/CMR)
  'storage.googleapis.com',        // MapBiomas (mapas anuais em COG)
  'data.inpe.br',                  // CBERS-4A (Brazil Data Cube / INPE)
  'planetarycomputer.microsoft.com', // Landsat (catálogo e autorização)
  'landsateuwest.blob.core.windows.net', // Landsat (arquivos)
  'ai4edataeuwest.blob.core.windows.net', // Uso do solo Esri/Impact Observatory (Planetary Computer)
  'modiseuwest.blob.core.windows.net',    // Áreas queimadas MODIS (Planetary Computer)
  'overpass-api.de',               // OpenStreetMap (rios, energia, pistas)
  'overpass.kumi.systems',         // OpenStreetMap (espelho)
  'overpass.private.coffee',       // OpenStreetMap (espelho)
  'maps.mail.ru',                  // OpenStreetMap (espelho)
  'www.snirh.gov.br',              // ANA (segundo servidor)
  'rest.isric.org',                // Solo (SoilGrids / ISRIC)
  'files.isric.org',               // Solo (mapas SoilGrids)
  'geoservicos.ibge.gov.br',       // IBGE (biomas, limites, fronteira)
  'sigel.aneel.gov.br',            // ANEEL (usinas, linhas de transmissão)
  'dadosabertos.aneel.gov.br',     // ANEEL (geração distribuída)
  'metadados.snirh.gov.br',        // ANA (hidrografia, outorgas, pivôs)
  'portal1.snirh.gov.br',          // ANA (ArcGIS)
  'geoservicos.sgb.gov.br',        // Serviço Geológico do Brasil
  'geo.anm.gov.br',                // ANM (processos minerários)
  'geoserver.florestal.gov.br',    // SFB (florestas públicas)
  'portal.iphan.gov.br',           // IPHAN (sítios arqueológicos)
  'www.terraclass.gov.br',         // TerraClass (INPE/Embrapa, uso da terra 2008–2024)
  'terraclass.gov.br',             // TerraClass (sem www)
  'geoinfo.dados.embrapa.br',      // Embrapa (solos, aptidão agrícola)
];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });
}

async function repassar(alvo, req) {
  let u;
  try { u = new URL(alvo); } catch { return json({ erro: 'endereço inválido' }, 400); }
  if (!PERMITIDOS.includes(u.hostname)) return json({ erro: 'endereço não permitido: ' + u.hostname }, 403);
  const cab = { 'User-Agent': UA, 'Accept': '*/*' };
  const range = req && req.headers.get('Range');
  if (range) cab['Range'] = range;   // leitura parcial de imagens (COG)
  // Guarda só respostas boas. Antes guardava tudo por 1 h, inclusive erro 502 do órgão: as novas tentativas
  // do app recebiam o mesmo erro guardado (causa do "PRODES 502 após três tentativas", 17/12/2026).
  const r = await fetch(u.toString(), { headers: cab, cf: range ? undefined : { cacheEverything: true, cacheTtlByStatus: { '200-299': 3600, '404': 60, '500-599': 0 } } });
  const h = new Headers(CORS);
  h.set('Content-Type', r.headers.get('Content-Type') || 'application/octet-stream');
  for (const k of ['Content-Range', 'Content-Length', 'Accept-Ranges']) if (r.headers.get(k)) h.set(k, r.headers.get(k));
  h.set('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
  h.set('Cache-Control', 'public, max-age=1800');
  return new Response(r.body, { status: r.status, headers: h });
}

function diaUTC(deslocDias) {
  const d = new Date(Date.now() - deslocDias * 86400000);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

async function focos(params) {
  const b = (params.get('bbox') || '').split(',').map(Number);
  if (b.length !== 4 || b.some(isNaN)) return json({ erro: 'bbox inválido' }, 400);
  const dias = Math.min(30, Math.max(1, +params.get('dias') || 10));
  const base = 'https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/diario/Brasil/';
  const saida = [], lidos = [];
  await Promise.all(Array.from({ length: dias + 1 }, async (_, k) => {
    const nome = `focos_diario_br_${diaUTC(k)}.csv`;
    try {
      const r = await fetch(base + nome, { headers: { 'User-Agent': UA }, cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': k === 0 ? 1800 : 86400, '404': 300, '500-599': 0 } } });
      if (!r.ok) return;
      const txt = await r.text();
      const linhas = txt.split(/\r?\n/);
      const cab = linhas[0].split(',').map(s => s.trim().toLowerCase());
      const iLat = cab.indexOf('lat'), iLon = cab.indexOf('lon');
      if (iLat < 0 || iLon < 0) return;
      lidos.push(nome);
      for (let i = 1; i < linhas.length; i++) {
        const c = linhas[i].split(',');
        if (c.length < cab.length) continue;
        const lat = +c[iLat], lon = +c[iLon];
        if (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]) {
          const o = {}; cab.forEach((k2, j) => o[k2] = c[j]); saida.push(o);
        }
      }
    } catch (e) { /* dia sem arquivo: ignora */ }
  }));
  return json({ arquivos: lidos.sort(), focos: saida });
}

// Base própria: lê do R2 (binding BASE, em ponte/wrangler.toml). Só arquivos .json dentro de <UF>/.
async function base(u, env) {
  if (!env || !env.BASE) return json({ erro: 'base própria ainda não configurada no servidor-ponte' }, 503);
  const k = decodeURIComponent(u.pathname.slice('/base/'.length));
  if (!/^[A-Z]{2}\/[a-z0-9_\-\/]+\.json$/.test(k) || k.includes('..') || k.includes('//')) return json({ erro: 'caminho inválido' }, 400);
  const o = await env.BASE.get(k);
  if (!o) return json({ erro: 'não encontrado na base própria' }, 404);
  const h = new Headers(CORS);
  h.set('Content-Type', 'application/json; charset=utf-8');
  // meta.json muda toda semana; os blocos vêm com ?v=<data da geração>, então podem ficar 7 dias em cache
  h.set('Cache-Control', k.endsWith('/meta.json') ? 'public, max-age=600' : 'public, max-age=604800');
  if (o.httpEtag) h.set('ETag', o.httpEtag);
  return new Response(o.body, { headers: h });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const u = new URL(req.url);
    if (u.pathname === '/saude') return json({ ok: true, versao: VERSAO_PONTE, base: !!(env && env.BASE) });
    if (u.pathname.startsWith('/base/')) {
      try { return await base(u, env); } catch (e) { return json({ erro: 'falha ao ler a base própria: ' + e.message }, 502); }
    }
    if (u.pathname === '/focos') return focos(u.searchParams);
    const alvo = u.searchParams.get('url');
    if (!alvo) return json({ erro: 'informe ?url=' }, 400);
    try { return await repassar(alvo, req); }
    catch (e) { return json({ erro: 'falha ao consultar a base: ' + e.message }, 502); }
  },
};
