/* AGENTE 02 — ESPECIALISTA EM PRODES (monitoramento de desmatamento, INPE/TerraBrasilis).
   Consulta cada camada separadamente para saber exatamente o que respondeu:
   PRODES Amazônia Legal e PRODES Cerrado (desmatamento anual mapeado) e DETER Amazônia e Cerrado (alertas).
   Desmatamento mapeado, alerta e alteração de cobertura são coisas diferentes; nenhum deles é infração confirmada. */
'use strict';
(function () {
  const A = window.AGI;
  const TBR = 'https://terrabrasilis.dpi.inpe.br/geoserver';
  const CAMADAS = [
    { k: 'prodes_amz', tipo: 'prodes', ws: 'prodes-legal-amz', camada: 'yearly_deforestation', nome: 'PRODES Amazônia Legal' },
    { k: 'prodes_cer', tipo: 'prodes', ws: 'prodes-cerrado-nb', camada: 'yearly_deforestation', nome: 'PRODES Cerrado' },
    { k: 'deter_amz', tipo: 'deter', ws: 'deter-amz', camada: 'deter_amz', nome: 'DETER Amazônia' },
    { k: 'deter_cer', tipo: 'deter', ws: 'deter-cerrado-nb', camada: 'deter_cerrado', nome: 'DETER Cerrado' },
  ];
  const wfs = (c, b) => `${TBR}/${c.ws}/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=${c.ws}:${c.camada}&outputFormat=application/json&srsName=EPSG:4326&maxFeatures=3000&bbox=${bboxStr(b)}`;
  const anoDe = p => { let a = +(p.year || p.ano); if (!a) { const m = String(p.class_name || p.main_class || '').match(/(19|20)\d\d/); a = m ? +m[0] : NaN; } return a; };
  const CLASSE = k => typeof deterNome === 'function' ? deterNome(k) : String(k || 'não informada').replace(/_/g, ' ').toLowerCase();

  A.registrar({
    id: 'prodes', nome: 'Especialista em PRODES', especialidade: 'Monitoramento de desmatamento (INPE)', icone: '🌳',
    descricao: 'Cruza o desmatamento anual mapeado pelo PRODES e os alertas do DETER com o limite da propriedade e com o CAR, ano a ano.',
    objetivo: 'Identificar supressão de vegetação nativa mapeada pelo INPE dentro da propriedade, com período de referência e área.',
    depende: ['car'], tempoMs: 180000,
    async executar(ctx, R) {
      const { F, areaHa, bbox } = ctx.geo, carF = ctx.car && ctx.car.proprio;
      const resp = {};
      await Promise.all(CAMADAS.map(async c => {
        try { const fc = await getGeo(wfs(c, bbox)); resp[c.k] = fc.features || []; R.fontes.push({ nome: c.nome + ' (TerraBrasilis)', orgao: 'INPE', url: 'terrabrasilis.dpi.inpe.br', reserva: false, situacao: 'ok', referencia: 'consulta ao vivo em ' + A.dataBR(new Date().toISOString()) }); }
        catch (e) { resp[c.k] = null; R.fontes.push({ nome: c.nome + ' (TerraBrasilis)', orgao: 'INPE', url: 'terrabrasilis.dpi.inpe.br', situacao: 'falhou', erro: e.message }); }
      }));
      const falhas = CAMADAS.filter(c => resp[c.k] === null);
      const prodesOk = CAMADAS.filter(c => c.tipo === 'prodes' && resp[c.k] !== null);
      if (!prodesOk.length) {
        R.situacao = 'fonte_indisponivel'; R.confianca = 'nao_se_aplica';
        R.interpretacao = 'O TerraBrasilis (INPE) não respondeu para nenhuma camada do PRODES. Não é possível afirmar se houve ou não desmatamento mapeado.';
        R.recomendacoes.push('Repetir a consulta mais tarde.');
        return;
      }
      A.calc(R, 'Área da propriedade (limite cadastrado no AgroSat)', areaHa, 'ha', 'área geodésica do polígono (Turf.js)');

      // ---- PRODES: desmatamento anual mapeado
      const vistos = new Set();
      const prodes = prodesOk.flatMap(c => resp[c.k].map(ft => ({ ft, c }))).map(({ ft, c }) => {
        const inter = A.intersecao(F, ft); return { ft, c, inter, oh: inter ? A.haDe(inter) : 0, ano: anoDe(ft.properties || {}), carOh: carF && inter ? (A.intersecao(carF, ft) ? A.haDe(A.intersecao(carF, ft)) : 0) : null };
      }).filter(r => r.oh > 0.01).filter(r => { const k = r.ano + ':' + r.oh.toFixed(3); if (vistos.has(k)) return false; vistos.add(k); return true; });
      const porAno = {};
      prodes.forEach(r => { const k = Number.isNaN(r.ano) ? 'sem ano' : String(r.ano); porAno[k] = (porAno[k] || 0) + r.oh; });
      const uTot = A.uniao(prodes.map(r => r.inter));
      const total = A.calc(R, 'Desmatamento PRODES dentro da propriedade (todos os anos)', uTot ? A.haDe(uTot) : prodes.reduce((s, r) => s + r.oh, 0), 'ha', 'união das interseções dos polígonos do PRODES com a propriedade (Turf.js)');
      const pos = prodes.filter(r => r.ano >= 2009), uPos = A.uniao(pos.map(r => r.inter));
      const depois = A.calc(R, 'Desmatamento PRODES depois de 22/07/2008 (anos PRODES 2009 em diante)', uPos ? A.haDe(uPos) : 0, 'ha', 'idem, só polígonos com ano ≥ 2009 (o ano PRODES vai de agosto a julho)');
      if (carF && uTot) { const ic = A.intersecao(carF, uTot); A.calc(R, 'Desmatamento PRODES dentro do CAR da propriedade', ic ? A.haDe(ic) : 0, 'ha', 'interseção da união dos polígonos do PRODES na propriedade com o CAR (Turf.js)'); }
      Object.keys(porAno).sort().forEach(a => A.calc(R, `PRODES ${a} dentro da propriedade`, porAno[a], 'ha', 'interseção (Turf.js)'));

      // ---- DETER: alertas (não é o mesmo que desmatamento mapeado)
      const deterOk = CAMADAS.filter(c => c.tipo === 'deter' && resp[c.k] !== null);
      const vD = new Set();
      const deter = deterOk.flatMap(c => resp[c.k].map(ft => ({ ft, c }))).map(({ ft, c }) => {
        const p = ft.properties || {}, inter = A.intersecao(F, ft);
        return { ft, c, oh: inter ? A.haDe(inter) : 0, classe: p.classname || p.class_name || p.classe, data: String(p.view_date || p.date || '').slice(0, 10), sat: [p.satellite, p.sensor].filter(Boolean).join(' / ') };
      }).filter(r => r.oh > 0.01).filter(r => { const k = r.data + r.classe + r.oh.toFixed(3); if (vD.has(k)) return false; vD.add(k); return true; })
        .sort((a, b) => b.data.localeCompare(a.data));
      if (deter.length) A.calc(R, 'Alertas DETER dentro da propriedade (soma das áreas)', deter.reduce((s, r) => s + r.oh, 0), 'ha', 'interseção de cada alerta com a propriedade (Turf.js)');

      R.dados = {
        prodes_por_ano: Object.fromEntries(Object.keys(porAno).sort().map(a => [a, +porAno[a].toFixed(4)])),
        prodes_total_ha: +total.toFixed(4), prodes_pos_2008_ha: +depois.toFixed(4),
        poligonos_prodes: prodes.map(r => ({ camada: r.c.nome, ano: Number.isNaN(r.ano) ? null : r.ano, area_na_propriedade_ha: +r.oh.toFixed(4), area_no_car_ha: r.carOh == null ? null : +r.carOh.toFixed(4) })),
        alertas_deter: deter.map(r => ({ camada: r.c.nome, classe: CLASSE(r.classe), data: r.data || null, satelite: r.sat || null, area_na_propriedade_ha: +r.oh.toFixed(4) })),
        camadas_sem_resposta: falhas.map(c => c.nome),
      };

      const partes = [];
      if (!prodes.length) partes.push(`Nenhum desmatamento mapeado pelo PRODES (${prodesOk.map(c => c.nome).join(' e ')}) dentro da propriedade.`);
      else {
        const anos = Object.keys(porAno).filter(a => a !== 'sem ano').map(Number).sort((a, b) => a - b);
        partes.push(`O PRODES mapeou ${A.fmtHa(total)} de supressão de vegetação nativa dentro da propriedade${anos.length ? `, entre os anos ${anos[0]} e ${anos[anos.length - 1]}` : ''}.`);
        partes.push(depois > 0 ? `${A.fmtHa(depois)} são posteriores ao marco de 22/07/2008 do Código Florestal.` : 'Toda a área mapeada é anterior ao marco de 22/07/2008 do Código Florestal.');
        if (depois > 0) {
          R.divergencias.push(`${A.fmtHa(depois)} de desmatamento PRODES depois de 2008 dentro da propriedade.`);
          R.recomendacoes.push('Verificar se a supressão posterior a 2008 tinha autorização (ASV) do órgão ambiental; sem autorização, pode exigir recomposição ou adesão ao PRA.');
        }
      }
      if (deterOk.length) partes.push(deter.length ? `O DETER registrou ${deter.length} alerta(s) dentro da propriedade (o mais recente em ${A.dataBR(deter[0].data)}, ${CLASSE(deter[0].classe)}). Alerta é um aviso rápido para fiscalização, não a medição anual do desmatamento.` : 'Nenhum alerta do DETER dentro da propriedade.');
      R.interpretacao = partes.join(' ') + ' Registro do PRODES ou alerta do DETER indicam alteração da cobertura vista por satélite; não significam, por si, infração ambiental.';

      if (falhas.length) R.limitacoes.push(`Não responderam: ${falhas.map(c => c.nome).join(', ')}. O resultado vale só para as camadas que responderam.`);
      R.limitacoes.push('PRODES: mapeamento anual com Landsat (30 m); polígonos pequenos (abaixo de ~1 a 6,25 ha, conforme o bioma) podem não ser mapeados. O ano PRODES vai de agosto do ano anterior a julho.',
        'Consulta restrita aos biomas Amazônia e Cerrado. A conferência com imagens de satélite de cada período fica com o agente de vegetação (etapa 4).');
      R.evidencias.camadas.push(A.evidencia('Desmatamento PRODES', '#ff9800', prodes.map(r => r.ft), ft => ({ ano: anoDe(ft.properties || {}) || null })));
      if (deter.length) R.evidencias.camadas.push(A.evidencia('Alertas DETER', '#ff4fd8', deter.map(r => r.ft), ft => ({ classe: CLASSE(ft.properties.classname), data: String(ft.properties.view_date || '').slice(0, 10) })));
      R.confianca = falhas.length ? 'media' : 'alta';
      R.situacao = (falhas.length || R.divergencias.length) ? 'concluido_com_ressalvas' : 'concluido';
    },
  });
})();
