/* AGENTE 04 — ESPECIALISTA EM EMBARGOS AMBIENTAIS (IBAMA).
   Consulta: embargosNaArea() (PAMGIA → base própria → SISCOM), no entorno de CONF.raioKm.
   Separa embargo que INCIDE sobre a propriedade (interseção) de embargo apenas PRÓXIMO.
   Não guarda nome nem CPF/CNPJ do embargado (LGPD). */
'use strict';
(function () {
  const A = window.AGI;
  const pick = (p, ...ks) => { for (const k of ks) { const h = Object.keys(p).find(x => x.toLowerCase() === k); if (h && p[h] != null && p[h] !== '') return p[h]; } return null; };
  const dataISO = v => v == null || v === '' ? null : (typeof v === 'number' || /^\d{11,}$/.test(String(v))) ? new Date(+v).toISOString().slice(0, 10) : String(v).slice(0, 10);
  function fonteEmb(fs) {
    if (fs._baseT) return { nome: 'Base própria do AgroSat (cópia dos embargos do IBAMA/PAMGIA)', orgao: 'IBAMA (cópia semanal)', url: 'pamgia.ibama.gov.br', reserva: true,
      referencia: fs._baseT.baixado ? 'copiada em ' + A.dataBR(fs._baseT.baixado) : 'data da cópia não informada', aviso: fs._reserva };
    if (fs._siscom)
      return { nome: 'SISCOM/IBAMA (GeoServer público)', orgao: 'IBAMA', url: 'siscom.ibama.gov.br', reserva: true, referencia: 'consulta ao vivo em ' + A.dataBR(new Date().toISOString()) };
    return { nome: 'Áreas embargadas do IBAMA — PAMGIA (cópia oficial do SISCOM)', orgao: 'IBAMA', url: 'pamgia.ibama.gov.br', reserva: false, referencia: 'consulta ao vivo em ' + A.dataBR(new Date().toISOString()) };
  }

  A.registrar({
    id: 'embargos', nome: 'Especialista em Embargos Ambientais', especialidade: 'Áreas embargadas pelo IBAMA', icone: '⛔',
    descricao: 'Consulta as áreas embargadas do IBAMA, separa o que incide sobre a propriedade do que está apenas no entorno e compara com o CAR.',
    objetivo: 'Verificar se há área embargada pelo IBAMA sobre a propriedade ou no entorno imediato.',
    depende: ['car'],
    async executar(ctx, R) {
      const { F } = ctx.geo, raio = (window.CONF && CONF.raioKm) || 5;
      let fs;
      try { fs = await embargosNaArea(ctx.geo.entorno(raio), ctx.uf); }
      catch (e) {
        R.fontes.push({ nome: 'Embargos do IBAMA (PAMGIA, base própria e SISCOM)', orgao: 'IBAMA', situacao: 'falhou', erro: e.message });
        R.situacao = 'fonte_indisponivel'; R.confianca = 'nao_se_aplica';
        R.interpretacao = `As bases de embargos do IBAMA não responderam (${e.message}). Não é possível afirmar se há ou não embargo.`;
        R.recomendacoes.push('Repetir a consulta mais tarde ou emitir a certidão de embargos no site do IBAMA.');
        return;
      }
      const fonte = fonteEmb(fs); R.fontes.push(Object.assign(fonte, { situacao: 'ok' }));
      if (fonte.aviso) R.limitacoes.push(fonte.aviso);
      const carF = ctx.car && ctx.car.proprio;
      const rows = fs.map(ft => {
        const p = ft.properties || {}, inter = A.intersecao(F, ft), oh = inter ? A.haDe(inter) : 0;
        let km = 0; if (!oh) { try { km = distKm(F, ft); } catch (e) { km = NaN; } }
        const noCar = carF ? (A.intersecao(carF, ft) ? A.haDe(A.intersecao(carF, ft)) : 0) : null;
        // só campos técnicos; nada de nome/CPF/CNPJ do embargado
        return { ft, inter, oh, km, noCar, tad: pick(p, 'num_tad', 'numero_tad', 'nr_tad') || '—', serie: pick(p, 'serie_tad') || '', seq: pick(p, 'seq_tad') || '',
          data: dataISO(pick(p, 'dat_embargo', 'dat_embarg', 'data_tad')), alteracao: dataISO(pick(p, 'dat_ult_alteracao', 'dat_ult_al')),
          processo: pick(p, 'num_processo') || '', auto: pick(p, 'num_auto_infracao') || '', descricao: String(pick(p, 'des_infracao', 'des_tad', 'des_infrac') || '').slice(0, 400),
          areaDecl: +pick(p, 'qtd_area_embargada', 'qtd_area_e', 'area_ha') || null, areaGeo: A.haDe(ft), municipio: pick(p, 'municipio', 'nom_municipio', 'nom_munici') || '',
          situacao: pick(p, 'sit_desmatamento', 'des_status', 'situacao') || '' };
      }).filter(r => r.oh > 0 || r.km <= raio).sort((a, b) => a.km - b.km || b.oh - a.oh);
      const dentro = rows.filter(r => r.oh > 0), perto = rows.filter(r => !r.oh);
      const ficha = r => ({ tad: r.tad, serie: r.serie, sequencia: r.seq, data_embargo: r.data, ultima_alteracao: r.alteracao, processo: r.processo, auto_infracao: r.auto,
        descricao: r.descricao, area_embargada_declarada_ha: r.areaDecl, area_desenho_ha: +r.areaGeo.toFixed(4), municipio: r.municipio, situacao: r.situacao });
      R.dados = { raio_km: raio, incidentes: dentro.map(r => Object.assign(ficha(r), { area_na_propriedade_ha: +r.oh.toFixed(4), area_no_car_ha: r.noCar == null ? null : +r.noCar.toFixed(4) })),
        no_entorno: perto.map(r => Object.assign(ficha(r), { distancia_km: +r.km.toFixed(3) })) };

      if (dentro.length) {
        const u = A.uniao(dentro.map(r => r.inter));
        const haIn = A.calc(R, 'Área embargada dentro da propriedade', u ? A.haDe(u) : dentro.reduce((s, r) => s + r.oh, 0), 'ha', 'união das interseções dos polígonos de embargo com a propriedade (Turf.js)');
        A.calc(R, 'Parte da propriedade com embargo', haIn / ctx.geo.areaHa * 100, '%', 'área embargada ÷ área da propriedade');
        if (carF && u) { const ic = A.intersecao(carF, u); A.calc(R, 'Área embargada dentro do CAR da propriedade', ic ? A.haDe(ic) : 0, 'ha', 'interseção da união dos embargos na propriedade com o CAR (Turf.js)'); }
        R.interpretacao = `${dentro.length} área(s) embargada(s) pelo IBAMA incidem sobre o limite da propriedade, somando ${A.fmtHa(haIn)}` +
          ` (TAD ${dentro.map(r => r.tad).join(', ')}).${perto.length ? ` Há ainda ${perto.length} embargo(s) no entorno de ${raio} km, que não incidem sobre a propriedade.` : ''}` +
          ' O embargo é uma medida administrativa registrada pelo IBAMA; a situação atual (vigente, suspenso ou desembargado) deve ser confirmada na certidão do órgão.';
        R.divergencias.push(`Embargo do IBAMA incidente sobre ${A.fmtHa(haIn)} da propriedade.`);
        R.recomendacoes.push('Emitir a certidão de embargos no site do IBAMA e consultar o processo para saber a situação atual.', 'Não usar a área embargada para atividades proibidas pelo termo de embargo.');
        R.situacao = 'concluido_com_ressalvas';
      } else {
        R.interpretacao = perto.length
          ? `Nenhum embargo do IBAMA incide sobre a propriedade. Há ${perto.length} embargo(s) no entorno de ${raio} km (o mais próximo a ${perto[0].km.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km), que não atingem a área.`
          : `Nenhum embargo do IBAMA sobre a propriedade nem num raio de ${raio} km.`;
        R.situacao = fonte.reserva ? 'concluido_com_ressalvas' : 'concluido';
      }
      perto.forEach(r => calcDist(R, r));
      R.limitacoes.push('Consulta só aos embargos federais do IBAMA. Embargos de órgãos estaduais (no MA, SEMA) e do ICMBio não estão nesta base.',
        'Embargos sem polígono (só com ponto ou descrição) podem não aparecer na consulta geográfica.');
      R.evidencias.camadas.push(A.evidencia('Embargos que incidem na propriedade', '#ff3b3b', dentro.map(r => r.ft), ft => ({ tad: ft.properties.num_tad || '' })));
      if (perto.length) R.evidencias.camadas.push(A.evidencia(`Embargos no entorno (${raio} km)`, '#ff9a9a', perto.map(r => r.ft), ft => ({ tad: ft.properties.num_tad || '' })));
      R.confianca = fonte.reserva ? 'media' : 'alta';
    },
  });
  function calcDist(R, r) { A.calc(R, `Distância do embargo TAD ${r.tad} até a propriedade`, r.km, 'km', 'menor distância entre os vértices do embargo e o limite (Turf.js)'); }
})();
