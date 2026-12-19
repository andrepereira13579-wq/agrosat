/* AgroSat Inteligência — núcleo comum dos agentes especialistas.
   Define o formato padrão do resultado, as situações possíveis, a geometria de referência (com código de versão),
   a fila que limita as consultas simultâneas e o registro dos agentes.
   Regra de ouro: falha de consulta nunca vira "nada encontrado"; todo número tem origem e método. */
'use strict';
(function () {
  const ESTADOS = {
    aguardando: 'Aguardando execução',
    em_processamento: 'Em processamento',
    concluido: 'Concluído',
    concluido_com_ressalvas: 'Concluído com ressalvas',
    sem_dados: 'Sem dados disponíveis',
    fonte_indisponivel: 'Fonte indisponível',
    falha: 'Falha na consulta',
    necessita_revisao: 'Necessita de revisão',
  };
  const CONFIANCA = { alta: 'Alta', media: 'Média', baixa: 'Baixa', nao_se_aplica: 'Não se aplica' };

  const agentes = new Map();
  // Para criar um agente novo: um arquivo em inteligencia/agentes/ que chama AGI.registrar({...}).
  // Campos: id, nome, especialidade, icone, descricao, objetivo, depende (ids), tempoMs, executar(ctx, R).
  function registrar(a) {
    if (!/^[a-z0-9_]{2,30}$/.test(a.id)) throw new Error('id de agente inválido: ' + a.id);
    if (typeof a.executar !== 'function') throw new Error('agente sem executar(): ' + a.id);
    agentes.set(a.id, Object.assign({ depende: [], tempoMs: 150000, icone: '•' }, a));
  }

  // ---------------------------------------------------------------- geometria de referência
  const arred = c => Array.isArray(c[0]) ? c.map(arred) : [Math.round(c[0] * 1e6) / 1e6, Math.round(c[1] * 1e6) / 1e6];
  async function sha256(txt) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  // Mesma geometria → mesmo código; qualquer mudança no limite → código novo (nova versão no banco).
  async function geometria(f) {
    if (!f || !f.polys || !f.polys.length) throw new Error('fazenda sem perímetro');
    const multi = { type: 'MultiPolygon', coordinates: f.polys.map(arred) };
    const F = turf.feature(multi);
    const hash = await sha256(JSON.stringify(multi.coordinates));
    return {
      F, geojson: multi, hash,
      areaHa: turf.area(F) / 1e4,
      bbox: turf.bbox(F),
      centro: turf.centroid(F).geometry.coordinates,
      entorno: (km) => turf.bbox(turf.buffer(F, km, { units: 'kilometers' })),
    };
  }

  // ---------------------------------------------------------------- formato padrão do resultado
  function novoResultado(agente, ctx) {
    return {
      propriedade: { id: ctx.f.id, nome: ctx.f.name, uf: ctx.uf, car: ctx.f.car || null, farm_id: ctx.farmId || null,
        geometria_versao: ctx.geoVersao || null, geometria_hash: ctx.geo.hash, area_ha: +ctx.geo.areaHa.toFixed(4) },
      agente: agente.id, nome: agente.nome, especialidade: agente.especialidade, objetivo: agente.objetivo,
      fontes: [], consultado_em: new Date().toISOString(),
      dados: {}, calculos: [], interpretacao: '', evidencias: { camadas: [] },
      confianca: 'nao_se_aplica', limitacoes: [], recomendacoes: [], divergencias: [],
      situacao: 'em_processamento', duracao_ms: null, erro: null,
    };
  }
  // cálculo sempre com valor, unidade e método (para a auditoria conferir)
  const calc = (R, descricao, valor, unidade, metodo) => { R.calculos.push({ descricao, valor: valor == null || Number.isNaN(valor) ? null : +(+valor).toFixed(4), unidade, metodo }); return valor; };

  // ---------------------------------------------------------------- utilidades geográficas (Turf, geodésico)
  const haDe = ft => { try { return turf.area(ft) / 1e4; } catch (e) { return NaN; } };
  function intersecao(a, b) { try { return turf.intersect(a, b); } catch (e) { return null; } }
  function uniao(fs) {
    let u = null;
    for (const ft of fs) { if (!ft) continue; try { u = u ? turf.union(u, ft) : ft; } catch (e) { /* geometria problemática: ignora */ } }
    return u;
  }
  function diferenca(a, b) { try { return b ? turf.difference(a, b) : a; } catch (e) { return null; } }
  // evidência para o mapa/relatório: geometria simplificada (≈2 m) e só os atributos escolhidos
  function evidencia(nome, cor, feats, props) {
    const fs = feats.filter(Boolean).slice(0, 200).map(ft => {
      let g = ft.geometry || ft;
      try { g = turf.simplify(turf.feature(g), { tolerance: 0.00002, highQuality: false }).geometry; } catch (e) { /* mantém */ }
      return { type: 'Feature', properties: props ? props(ft) : {}, geometry: { type: g.type, coordinates: arred(g.coordinates) } };
    });
    return { nome, cor, geojson: { type: 'FeatureCollection', features: fs } };
  }
  const fmtHa = v => v > 0 && v < 0.01 ? 'menos de 0,01 ha' : `${(+v).toLocaleString('pt-BR', { maximumFractionDigits: v < 10 ? 2 : v < 100 ? 1 : 0 })} ha`;
  const fmtPct = v => `${(+v).toLocaleString('pt-BR', { maximumFractionDigits: v < 1 ? 2 : 0 })}%`;
  const dataBR = iso => iso ? new Date(String(iso).length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('pt-BR') : '';

  // ---------------------------------------------------------------- fila (evita sobrecarregar órgãos e aparelho)
  function fila(limite) {
    let ativos = 0; const espera = [];
    const proximo = () => { if (ativos >= limite || !espera.length) return; ativos++; const [fn, ok, er] = espera.shift(); fn().then(ok, er).finally(() => { ativos--; proximo(); }); };
    return fn => new Promise((ok, er) => { espera.push([fn, ok, er]); proximo(); });
  }
  const FILA_GLOBAL = fila(4);   // no máximo 4 agentes consultando ao mesmo tempo, mesmo com várias fazendas

  const limite = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg || `não respondeu em ${Math.round(ms / 1000)} s`)), ms))]);

  window.AGI = { ESTADOS, CONFIANCA, agentes, registrar, geometria, sha256, novoResultado, calc, haDe, intersecao, uniao, diferenca,
    evidencia, fmtHa, fmtPct, dataBR, fila, FILA_GLOBAL, limite, VERSAO: 1 };
})();
