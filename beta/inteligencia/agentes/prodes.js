/* AGENTE 02 — ESPECIALISTA EM PRODES (monitoramento de desmatamento, INPE/TerraBrasilis).
   Consulta cada camada separadamente para saber exatamente o que respondeu:
   PRODES Amazônia Legal e PRODES Cerrado (desmatamento anual mapeado) e DETER Amazônia e Cerrado (alertas).
   Desmatamento mapeado, alerta e alteração de cobertura são coisas diferentes; nenhum deles é infração confirmada. */
'use strict';
(function () {
  const A = window.AGI;
  // Consulta robusta (tentativas, paginação, cópia local, situação de cada camada) em terrabrasilis.js
  const DETER = [
    { k: 'deter_amz', ws: 'deter-amz', camada: 'deter_amz', nome: 'DETER Amazônia' },
    { k: 'deter_cer', ws: 'deter-cerrado-nb', camada: 'deter_cerrado', nome: 'DETER Cerrado' },
  ];
  const CLASSE = k => typeof deterNome === 'function' ? deterNome(k) : String(k || 'não informada').replace(/_/g, ' ').toLowerCase();
  const TIPO_NOME = { incremento: 'incremento anual', residuo: 'resíduo', acumulado: 'desmatamento acumulado' };
  const tentTxt = ts => (ts || []).map(t => t.status || 'sem resposta').join(', ');

  A.registrar({
    id: 'prodes', nome: 'Especialista em PRODES', especialidade: 'Monitoramento de desmatamento (INPE)', icone: '🌳',
    descricao: 'Cruza o desmatamento anual mapeado pelo PRODES e os alertas do DETER com o limite da propriedade e com o CAR, ano a ano.',
    objetivo: 'Identificar supressão de vegetação nativa mapeada pelo INPE dentro da propriedade, com período de referência e área.',
    depende: ['car'], tempoMs: 180000,
    async executar(ctx, R) {
      const { F, areaHa, bbox } = ctx.geo, carF = ctx.car && ctx.car.proprio;
      const [feats, deterResp] = await Promise.all([
        prodesNaArea(bbox),
        Promise.all(DETER.map(async c => {
          try { const r = await tbCamada(c.ws, c.camada, bbox, { pagina: 3000, maxPaginas: 1 }); return { c, fs: r.features, tent: r.tentativas }; }
          catch (e) { return { c, fs: null, erro: e.message, tent: e.tentativas }; }
        })),
      ]);
      const info = feats._prodes;
      // Origem, data e situação de cada consulta
      for (const c of info.camadas) R.fontes.push({
        nome: `PRODES ${c.bioma} — ${TIPO_NOME[c.tipo]} (TerraBrasilis)`, orgao: 'INPE', url: c.camada, reserva: false,
        situacao: c.situacao === 'ao_vivo' ? 'ok' : 'falhou', origem: c.origem,
        referencia: c.situacao === 'ao_vivo' ? `consulta ao vivo em ${A.dataBR(c.consultado_em)}${c.publicado ? `; publicado pelo INPE em ${A.dataBR(c.publicado)}` : ''}` : null,
        erro: c.erro || null, tentativas: tentTxt(c.tentativas), registros: c.registros, truncado: !!c.truncado,
      });
      for (const d of deterResp) R.fontes.push({ nome: d.c.nome + ' (TerraBrasilis)', orgao: 'INPE', url: `${d.c.ws}:${d.c.camada}`, situacao: d.fs ? 'ok' : 'falhou', origem: d.fs ? 'consulta ao vivo' : 'não consultado', referencia: d.fs ? 'consulta ao vivo em ' + A.dataBR(info.consultado_em) : null, erro: d.erro || null, tentativas: tentTxt(d.tent) });

      const metaTxt = Object.entries(info.meta).filter(([, m]) => m && m.ultimoAno).map(([k, m]) => `${k === 'cer' ? 'Cerrado' : 'Amazônia Legal'}: até ${m.ultimoAno}`);
      if (info.situacao === 'indisponivel') {
        R.situacao = 'fonte_indisponivel'; R.confianca = 'nao_se_aplica';
        R.interpretacao = 'Não consultado – indisponibilidade do serviço. O TerraBrasilis (INPE) não respondeu ao PRODES depois de várias tentativas com espera crescente. Não é possível afirmar se houve ou não desmatamento mapeado; as demais análises seguem normalmente.';
        if (info.copia.length) {
          const an = prodesAnalise(F, info.copia.flatMap(c => c.features), info, carF);
          R.dados = { ultima_consulta_valida: { aviso: 'dado antigo guardado neste aparelho; não é a situação atual', guardada_em: [...new Set(info.copia.map(c => c.salvo_em))], desmatamento_total_ha: +an.totalHa.toFixed(4), percentual_do_imovel: +an.totalPct.toFixed(2) } };
          R.limitacoes.push(`Existe uma consulta válida anterior (${[...new Set(info.copia.map(c => A.dataBR(c.salvo_em)))].join(', ')}), guardada neste aparelho; ela não foi usada como resultado atual.`);
        }
        R.recomendacoes.push('Repetir a consulta mais tarde.');
        return;
      }
      A.calc(R, 'Área da propriedade (limite cadastrado no AgroSat)', areaHa, 'ha', 'área geodésica do polígono (Turf.js)');

      // ---- PRODES: cruzamento espacial com a propriedade e o CAR
      const an = prodesAnalise(F, feats, info, carF);
      const total = A.calc(R, 'Desmatamento PRODES dentro da propriedade (acumulado + incrementos + resíduo)', an.totalHa, 'ha', 'união das interseções dos polígonos do PRODES com a propriedade (Turf.js)');
      A.calc(R, 'Percentual da propriedade com desmatamento PRODES', an.totalPct, '%', 'área desmatada ÷ área da propriedade × 100');
      A.calc(R, `Desmatamento acumulado antigo (até ${an.acumulado.ate.join('/') || '2000 Cerrado / 2007 Amazônia'})`, an.acumulado.ha, 'ha', 'camadas accumulated_deforestation do PRODES ∩ propriedade');
      A.calc(R, 'Incrementos anuais do PRODES dentro da propriedade', an.incremento.ha, 'ha', 'camada yearly_deforestation ∩ propriedade (união)');
      const depois = A.calc(R, 'Incrementos depois de 22/07/2008 (anos PRODES 2009 em diante)', an.incremento.pos2008Ha, 'ha', 'idem, só polígonos com ano ≥ 2009 (o ano PRODES vai de agosto a julho)');
      if (an.residuo.ha > 0) A.calc(R, 'Resíduo PRODES (desmatamento de anos anteriores identificado depois)', an.residuo.ha, 'ha', 'camada residual ∩ propriedade (união)');
      if (an.novo.ano) A.calc(R, `Incremento novo — PRODES ${an.novo.ano} (ano mais recente publicado)`, an.novo.ha, 'ha', 'polígonos do último ano publicado ∩ propriedade');
      if (an.dentroCarHa != null) A.calc(R, 'Desmatamento PRODES dentro do CAR da propriedade', an.dentroCarHa, 'ha', 'interseção da união dos polígonos do PRODES na propriedade com o CAR (Turf.js)');
      Object.keys(an.incremento.porAno).sort().forEach(a => A.calc(R, `PRODES ${a} dentro da propriedade`, an.incremento.porAno[a], 'ha', 'interseção (Turf.js)'));

      // ---- DETER: alertas (não é o mesmo que desmatamento mapeado)
      const deterOk = deterResp.filter(d => d.fs), falhasD = deterResp.filter(d => !d.fs);
      const vD = new Set();
      const deter = deterOk.flatMap(d => d.fs.map(ft => ({ ft, c: d.c }))).map(({ ft, c }) => {
        const p = ft.properties || {}, inter = A.intersecao(F, ft);
        return { ft, c, oh: inter ? A.haDe(inter) : 0, classe: p.classname || p.class_name || p.classe, data: String(p.view_date || p.date || '').slice(0, 10), sat: [p.satellite, p.sensor].filter(Boolean).join(' / ') };
      }).filter(r => r.oh > 0.01).filter(r => { const k = r.data + r.classe + r.oh.toFixed(3); if (vD.has(k)) return false; vD.add(k); return true; })
        .sort((a, b) => b.data.localeCompare(a.data));
      if (deter.length) A.calc(R, 'Alertas DETER dentro da propriedade (soma das áreas)', deter.reduce((s, r) => s + r.oh, 0), 'ha', 'interseção de cada alerta com a propriedade (Turf.js)');

      const falhas = info.camadas.filter(c => c.situacao !== 'ao_vivo');
      R.dados = {
        situacao_da_consulta: info.situacao,
        consultado_em: info.consultado_em,
        ano_mais_recente_publicado: Object.fromEntries(Object.entries(info.meta).map(([k, m]) => [k === 'cer' ? 'cerrado' : 'amazonia_legal', m && m.ultimoAno || null])),
        prodes_total_ha: +total.toFixed(4), prodes_total_pct: +an.totalPct.toFixed(2),
        acumulado_ha: +an.acumulado.ha.toFixed(4), incrementos_ha: +an.incremento.ha.toFixed(4), residuo_ha: +an.residuo.ha.toFixed(4),
        prodes_pos_2008_ha: +depois.toFixed(4), incremento_novo: an.novo.ano ? { ano: an.novo.ano, ha: +an.novo.ha.toFixed(4) } : null,
        prodes_por_ano: Object.fromEntries(Object.keys(an.incremento.porAno).sort().map(a => [a, +an.incremento.porAno[a].toFixed(4)])),
        poligonos_prodes: an.rows.map(r => ({ tipo: r.tipo, bioma: r.bioma, ano: Number.isNaN(r.ano) ? null : r.ano, novo: r.novo, data_imagem: r.data_imagem, area_na_propriedade_ha: +r.ha.toFixed(4), percentual_do_imovel: +r.pct.toFixed(3), uuid_inpe: r.uuid })),
        alertas_deter: deter.map(r => ({ camada: r.c.nome, classe: CLASSE(r.classe), data: r.data || null, satelite: r.sat || null, area_na_propriedade_ha: +r.oh.toFixed(4) })),
        camadas_sem_resposta: [...falhas.map(c => `PRODES ${c.bioma} — ${TIPO_NOME[c.tipo]}`), ...falhasD.map(d => d.c.nome)],
      };

      const partes = [];
      if (!an.rows.length) partes.push('Nenhum desmatamento mapeado pelo PRODES dentro da propriedade.');
      else {
        const anos = Object.keys(an.incremento.porAno).filter(a => a !== 'sem ano').map(Number).sort((a, b) => a - b);
        partes.push(`O PRODES mapeou ${A.fmtHa(total)} de supressão de vegetação nativa dentro da propriedade (${A.fmtPct(an.totalPct)} da área).`);
        if (an.acumulado.ha > 0) partes.push(`${A.fmtHa(an.acumulado.ha)} são desmatamento acumulado antigo (até ${an.acumulado.ate.join('/')}).`);
        if (an.incremento.ha > 0) partes.push(`${A.fmtHa(an.incremento.ha)} são incrementos anuais${anos.length ? `, entre ${anos[0]} e ${anos[anos.length - 1]}` : ''}.`);
        if (an.residuo.ha > 0) partes.push(`${A.fmtHa(an.residuo.ha)} são resíduo (desmatamento de anos anteriores identificado depois).`);
        partes.push(depois > 0 ? `${A.fmtHa(depois)} de incrementos são posteriores ao marco de 22/07/2008 do Código Florestal.` : 'Nenhum incremento posterior ao marco de 22/07/2008 do Código Florestal.');
        if (an.novo.ano) partes.push(an.novo.ha > 0 ? `Há incremento novo no ano PRODES mais recente publicado (${an.novo.ano}): ${A.fmtHa(an.novo.ha)}.` : `Nenhum incremento no ano PRODES mais recente publicado (${an.novo.ano}).`);
        if (depois > 0) {
          R.divergencias.push(`${A.fmtHa(depois)} de desmatamento PRODES depois de 2008 dentro da propriedade.`);
          R.recomendacoes.push('Verificar se a supressão posterior a 2008 tinha autorização (ASV) do órgão ambiental; sem autorização, pode exigir recomposição ou adesão ao PRA.');
        }
      }
      if (deterOk.length) partes.push(deter.length ? `O DETER registrou ${deter.length} alerta(s) dentro da propriedade (o mais recente em ${A.dataBR(deter[0].data)}, ${CLASSE(deter[0].classe)}). Alerta é um aviso rápido para fiscalização, não a medição anual do desmatamento.` : 'Nenhum alerta do DETER dentro da propriedade.');
      R.interpretacao = partes.join(' ') + ' Registro do PRODES ou alerta do DETER indicam alteração da cobertura vista por satélite; não significam, por si, infração ambiental.';

      if (falhas.length || falhasD.length) R.limitacoes.push(`Não consultado – indisponibilidade do serviço: ${R.dados.camadas_sem_resposta.join(', ')}. O resultado vale só para as camadas que responderam.`);
      if (info.camadas.some(c => c.truncado)) R.limitacoes.push('Área muito grande: o INPE devolveu mais polígonos do que o limite de leitura; parte pode não ter sido considerada.');
      if (metaTxt.length) R.limitacoes.push(`Dados do INPE disponíveis até o ano PRODES — ${metaTxt.join('; ')}. O ano PRODES vai de agosto do ano anterior a julho.`);
      R.limitacoes.push('PRODES: mapeamento anual com Landsat (30 m); polígonos pequenos (abaixo de ~1 a 6,25 ha, conforme o bioma) podem não ser mapeados.',
        'Consulta restrita aos biomas Amazônia e Cerrado. A conferência com imagens de satélite de cada período fica com o agente de vegetação (etapa 4).');
      R.evidencias.camadas.push(A.evidencia('Desmatamento PRODES', '#ff9800', an.rows.map(r => r.ft), ft => ({ tipo: ft.properties._tipo, ano: +ft.properties.year || null })));
      if (deter.length) R.evidencias.camadas.push(A.evidencia('Alertas DETER', '#ff4fd8', deter.map(r => r.ft), ft => ({ classe: CLASSE(ft.properties.classname), data: String(ft.properties.view_date || '').slice(0, 10) })));
      R.confianca = (falhas.length || falhasD.length) ? 'media' : 'alta';
      R.situacao = (falhas.length || falhasD.length || R.divergencias.length) ? 'concluido_com_ressalvas' : 'concluido';
    },
  });
})();
