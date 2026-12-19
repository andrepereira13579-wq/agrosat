/* AgroSat Inteligência — AGENTE COORDENADOR.
   Recebe a fazenda, monta a geometria de referência, registra a análise no banco (quando há conta),
   distribui as tarefas respeitando dependências (ex.: SIGEF compara com o CAR já consultado),
   controla tempo e falhas, grava cada resultado e confere se o conjunto está completo.
   Não tira conclusão sem evidência: agente que falhou fica como falha, nunca como "nada encontrado". */
'use strict';
(function () {
  const A = window.AGI;
  const versaoApp = () => { const m = (document.querySelector('footer.foot') || {}).textContent; return ((m || '').match(/versão (\d+)/) || [])[1] || null; };

  // ---------------------------------------------------------------- base compartilhada (Supabase)
  const conta = () => (window.AgroConta && AgroConta.pronto && AgroConta.org && AgroConta.sb) ? AgroConta : null;
  // fazenda do aparelho ganha um identificador permanente (client_uuid) para casar com o banco
  function idLocal(f) {
    if (!f.cuid) { f.cuid = crypto.randomUUID(); if (typeof saveFarms === 'function') saveFarms(); }
    return f.cuid;
  }
  async function registrarNoBanco(ctx, origem, ids) {
    const c = conta(); if (!c) return { salvo: false, motivo: 'sem conta conectada: o resultado fica só neste aparelho' };
    const { data, error } = await c.sb.rpc('sincronizar_fazenda', {
      p_org: c.org.id, p_client_uuid: idLocal(ctx.f), p_nome: ctx.f.name, p_uf: ctx.uf, p_car: ctx.f.car || null,
      p_geojson: ctx.geo.geojson, p_hash: ctx.geo.hash,
    });
    if (error) throw Object.assign(new Error(error.message), { servidor: true });
    const g = data[0]; ctx.farmId = g.farm_id; ctx.geoVersao = g.versao; ctx.geometriaId = g.geometria_id;
    const an = await c.sb.from('analises').insert({ farm_id: g.farm_id, geometria_id: g.geometria_id, origem, agentes: ids, versao_app: versaoApp(), created_by: c.user.id })
      .select('id').single();
    if (an.error) throw Object.assign(new Error(an.error.message), { servidor: true });
    ctx.analiseId = an.data.id;
    return { salvo: true };
  }
  async function gravarResultado(ctx, R) {
    const c = conta(); if (!c || !ctx.analiseId) return;
    const { error } = await c.sb.from('resultados_agentes').insert({
      analise_id: ctx.analiseId, agente: R.agente, especialidade: R.especialidade, objetivo: R.objetivo, situacao: R.situacao,
      fontes: R.fontes, consultado_em: R.consultado_em, dados: R.dados, calculos: R.calculos, interpretacao: R.interpretacao,
      evidencias: R.evidencias, confianca: R.confianca, limitacoes: R.limitacoes,
      recomendacoes: R.recomendacoes.concat(R.divergencias.map(d => 'Divergência: ' + d)), duracao_ms: R.duracao_ms, created_by: c.user.id,
    });
    if (error) { console.warn('resultado não gravado', R.agente, error.message); R.gravado = false; ctx.avisos.push(`resultado de ${R.nome} não foi gravado no banco: ${error.message}`); }
    else R.gravado = true;
  }

  // ---------------------------------------------------------------- execução
  // opcoes: { agentes: ['car', ...] (padrão: todos), origem: 'manual'|'cadastro'|'reexecucao', aoMudar(id, R, ctx) }
  async function executar(f, opcoes = {}) {
    const lista = (opcoes.agentes && opcoes.agentes.length ? opcoes.agentes : [...A.agentes.keys()]).filter(id => A.agentes.has(id));
    // inclui dependências pedidas por algum agente da lista (ex.: SIGEF precisa do CAR)
    const ids = [];
    const incluir = id => { if (ids.includes(id) || !A.agentes.has(id)) return; A.agentes.get(id).depende.forEach(incluir); ids.push(id); };
    lista.forEach(incluir);

    const ctx = { f, uf: (f.uf || 'MA').toUpperCase(), geo: await A.geometria(f), inicio: new Date().toISOString(), R: {}, avisos: [] };
    const aviso = opcoes.aoMudar || (() => {});
    ids.forEach(id => { const ag = A.agentes.get(id); ctx.R[id] = Object.assign(A.novoResultado(ag, ctx), { situacao: 'aguardando' }); aviso(id, ctx.R[id], ctx); });

    let banco;
    try { banco = await registrarNoBanco(ctx, opcoes.origem || 'manual', ids); }
    catch (e) {
      if (e.servidor && /licença|limite|perímetro|fora do Brasil/i.test(e.message)) throw e;   // regra do servidor: não roda
      banco = { salvo: false, motivo: 'não consegui registrar no banco (' + e.message + '): o resultado fica só neste aparelho' };
    }
    if (!banco.salvo) ctx.avisos.push(banco.motivo);
    ids.forEach(id => Object.assign(ctx.R[id].propriedade, { farm_id: ctx.farmId || null, geometria_versao: ctx.geoVersao || null }));

    const feito = {};
    const rodar = id => feito[id] || (feito[id] = (async () => {
      const ag = A.agentes.get(id);
      await Promise.all(ag.depende.filter(d => ids.includes(d)).map(rodar));
      const R = ctx.R[id];
      await A.FILA_GLOBAL(async () => {
        R.situacao = 'em_processamento'; R.consultado_em = new Date().toISOString(); aviso(id, R, ctx);
        const t0 = performance.now();
        try { await A.limite(ag.executar(ctx, R), ag.tempoMs, `a consulta passou de ${Math.round(ag.tempoMs / 60000)} min sem resposta`); }
        catch (e) {
          console.warn('agente', id, e);
          R.erro = e.message || String(e);
          if (R.situacao === 'em_processamento' || !R.situacao) R.situacao = 'falha';
          R.interpretacao = R.interpretacao || `A consulta não foi concluída (${R.erro}). Isto não significa que não existam registros: repita a análise mais tarde.`;
          R.confianca = 'nao_se_aplica';
        }
        if (R.situacao === 'em_processamento') R.situacao = 'falha';   // agente que não definiu a situação: trata como falha
        R.duracao_ms = Math.round(performance.now() - t0);
      });
      await gravarResultado(ctx, R);
      aviso(id, R, ctx);
    })());
    await Promise.all(ids.map(rodar));

    ctx.resumo = verificar(ctx, ids);
    ctx.fim = new Date().toISOString();
    const c = conta();
    if (c && ctx.analiseId) {
      const { error } = await c.sb.from('analises').update({ situacao: ctx.resumo.situacao, resumo: ctx.resumo, concluida_em: ctx.fim }).eq('id', ctx.analiseId);
      if (error) ctx.avisos.push('a conclusão da análise não foi gravada: ' + error.message);
    }
    guardarLocal(ctx);
    return ctx;
  }

  // conferência do coordenador: completo? fontes de reserva? divergências?
  function verificar(ctx, ids) {
    const cont = {}; ids.forEach(id => { const s = ctx.R[id].situacao; cont[s] = (cont[s] || 0) + 1; });
    const pendentes = ids.filter(id => ['falha', 'fonte_indisponivel'].includes(ctx.R[id].situacao));
    const reservas = ids.filter(id => ctx.R[id].fontes.some(x => x.reserva));
    const divergencias = ids.flatMap(id => ctx.R[id].divergencias.map(d => ({ agente: id, texto: d })));
    const revisao = ids.filter(id => ctx.R[id].situacao === 'necessita_revisao');
    let situacao = 'concluida';
    if (pendentes.length === ids.length) situacao = 'falhou';
    else if (pendentes.length || reservas.length || revisao.length || divergencias.length) situacao = 'concluida_com_ressalvas';
    const notas = [];
    if (pendentes.length) notas.push(`${pendentes.length} consulta(s) não concluída(s): ${pendentes.map(id => ctx.R[id].nome).join(', ')}. Repita a análise mais tarde; até lá, essas fontes não podem ser consideradas.`);
    if (reservas.length) notas.push(`Usada cópia de reserva (órgão fora do ar) em: ${reservas.map(id => ctx.R[id].nome).join(', ')}.`);
    if (revisao.length) notas.push(`Necessita de revisão: ${revisao.map(id => ctx.R[id].nome).join(', ')}.`);
    return { situacao, contagem: cont, pendentes, reservas, divergencias, notas, agentes: ids.length, avisos: ctx.avisos };
  }

  // última análise de cada fazenda fica no aparelho (para abrir sem internet); sem as camadas, para caber
  function guardarLocal(ctx) {
    try {
      const leve = { inicio: ctx.inicio, fim: ctx.fim, analiseId: ctx.analiseId || null, geoVersao: ctx.geoVersao || null, hash: ctx.geo.hash, resumo: ctx.resumo,
        R: Object.fromEntries(Object.entries(ctx.R).map(([k, R]) => [k, Object.assign({}, R, { evidencias: { camadas: R.evidencias.camadas.map(c => ({ nome: c.nome, cor: c.cor, n: c.geojson.features.length })) } })])) };
      localStorage.setItem('agrosat.intel.' + ctx.f.id, JSON.stringify(leve));
    } catch (e) { console.warn('análise não guardada no aparelho:', e.message); }
  }
  function ultimaLocal(f) { try { return JSON.parse(localStorage.getItem('agrosat.intel.' + f.id) || 'null'); } catch (e) { return null; } }

  // histórico no banco (análises anteriores continuam disponíveis)
  async function historico(f, limite = 20) {
    const c = conta(); if (!c || !f.cuid) return [];
    const fz = await c.sb.from('farms').select('id').eq('client_uuid', f.cuid).maybeSingle();
    if (fz.error || !fz.data) return [];
    const { data, error } = await c.sb.from('analises').select('id, situacao, origem, agentes, resumo, iniciada_em, concluida_em, farm_geometrias(versao, area_ha)')
      .eq('farm_id', fz.data.id).order('iniciada_em', { ascending: false }).limit(limite);
    if (error) throw error;
    return data;
  }
  async function resultadosDaAnalise(analiseId) {
    const c = conta(); if (!c) return [];
    const { data, error } = await c.sb.from('resultados_agentes').select('*').eq('analise_id', analiseId).order('created_at');
    if (error) throw error;
    return data;
  }

  Object.assign(A, { executar, verificar, historico, resultadosDaAnalise, ultimaLocal });
})();
