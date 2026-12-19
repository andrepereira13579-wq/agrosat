/* AGENTE 03 — ESPECIALISTA EM SIGEF (georreferenciamento e informações fundiárias, INCRA).
   Consulta: sigefNaArea() (Infra S.A. → base própria → Acervo Fundiário do INCRA).
   Compara parcelas certificadas com o limite cadastrado e com o CAR identificado pelo agente do CAR.
   Certificação de parcela NÃO comprova propriedade ou domínio. */
'use strict';
(function () {
  const A = window.AGI;
  const pick = (p, ...ks) => { for (const k of ks) if (p[k] != null && p[k] !== '') return p[k]; return null; };
  const dataISO = v => v == null || v === '' ? null : (typeof v === 'number' || /^\d{11,}$/.test(String(v))) ? new Date(+v).toISOString().slice(0, 10) : String(v).slice(0, 10);
  function fonteSIGEF(fs) {
    if (fs._baseT) return { nome: 'Base própria do AgroSat (cópia do SIGEF da Infra S.A.)', orgao: 'INCRA / Infra S.A. (cópia semanal)', url: 'geo.infrasa.gov.br', reserva: true,
      referencia: fs._baseT.baixado ? 'copiada em ' + A.dataBR(fs._baseT.baixado) : 'data da cópia não informada', aviso: fs._reserva };
    if (fs.some(f => f.properties && /Particular|Público/.test(f.properties._tema || '')))
      return { nome: 'Acervo Fundiário do INCRA (i3Geo)', orgao: 'INCRA', url: 'acervofundiario.incra.gov.br', reserva: true, referencia: 'consulta ao vivo em ' + A.dataBR(new Date().toISOString()), aviso: 'Base nacional da Infra S.A. fora do ar; usei o Acervo Fundiário do INCRA.' };
    return { nome: 'SIGEF Brasil — Infra S.A. (espelho oficial do SIGEF/INCRA)', orgao: 'INCRA / Infra S.A.', url: 'geo.infrasa.gov.br', reserva: false, referencia: 'consulta ao vivo em ' + A.dataBR(new Date().toISOString()) };
  }

  A.registrar({
    id: 'sigef', nome: 'Especialista em SIGEF', especialidade: 'Georreferenciamento e certificação fundiária (INCRA)', icone: '📐',
    descricao: 'Localiza parcelas certificadas no SIGEF, compara com o limite cadastrado e com o CAR e aponta sobreposições e áreas sem certificação.',
    objetivo: 'Verificar parcelas georreferenciadas e certificadas que tocam a propriedade e comparar os limites com o CAR.',
    depende: ['car'],
    async executar(ctx, R) {
      const { F, areaHa, bbox } = ctx.geo;
      let fs;
      try { fs = await sigefNaArea(bbox, ctx.uf); }
      catch (e) {
        R.fontes.push({ nome: 'SIGEF (Infra S.A., base própria e INCRA)', orgao: 'INCRA', situacao: 'falhou', erro: e.message });
        R.situacao = 'fonte_indisponivel'; R.confianca = 'nao_se_aplica';
        R.interpretacao = `Nenhuma fonte do SIGEF respondeu (${e.message}). Não é possível afirmar se a área é ou não certificada.`;
        R.recomendacoes.push('Repetir a consulta mais tarde ou pedir ao produtor o memorial/certificação do SIGEF.');
        return;
      }
      const fonte = fonteSIGEF(fs); R.fontes.push(Object.assign(fonte, { situacao: 'ok' }));
      if (fonte.aviso) R.limitacoes.push(fonte.aviso);

      let rows = fs.map(ft => {
        const p = ft.properties || {}, inter = A.intersecao(F, ft);
        return { ft, inter, oh: inter ? A.haDe(inter) : 0, area: A.haDe(ft), codigo: pick(p, 'parcela_co', 'codigo_imo', 'cod_imovel') || '—',
          imovel: pick(p, 'codigo_imo') || null, nome: pick(p, 'nome_area', 'nome_imove', 'denominaca') || '', situacao: pick(p, 'situacao_i', 'situ_imov') || '',
          status: pick(p, 'status') || p._tema || '', aprovacao: dataISO(pick(p, 'data_aprov', 'data_certi')), registro: pick(p, 'registro_m') || null };
      }).filter(r => r.oh > 0.01).sort((a, b) => b.oh - a.oh);
      // parcela vizinha que só encosta na divisa (diferença de traçado): não conta como parcela da propriedade
      const encostam = todas => todas.filter(r => r.oh < 0.5 && r.oh / areaHa < 0.01 && r.oh / r.area < 0.05);
      const vizinhas = encostam(rows); rows = rows.filter(r => !vizinhas.includes(r));

      A.calc(R, 'Área da propriedade (limite cadastrado no AgroSat)', areaHa, 'ha', 'área geodésica do polígono (Turf.js)');
      if (!rows.length) {
        R.situacao = fonte.reserva ? 'concluido_com_ressalvas' : 'sem_dados'; R.confianca = fonte.reserva ? 'media' : 'alta';
        R.dados = { parcelas: [], vizinhas_que_encostam: vizinhas.map(r => ({ parcela: r.codigo, imovel_incra: r.imovel, denominacao: r.nome, area_na_propriedade_ha: +r.oh.toFixed(4) })) };
        R.interpretacao = `Nenhuma parcela certificada no SIGEF foi encontrada sobre a área (${fonte.nome}). Isso indica que o imóvel pode não estar georreferenciado/certificado, mas a ausência na base consultada não é prova definitiva.`;
        R.recomendacoes.push('Confirmar com o produtor se há certificação no SIGEF; imóveis acima do limite legal de área precisam de georreferenciamento certificado para atos de registro (Lei 10.267/2001).');
        return;
      }
      const uniao = A.uniao(rows.map(r => r.inter));
      const cert = A.calc(R, 'Área da propriedade coberta por parcelas certificadas', uniao ? Math.min(A.haDe(uniao), areaHa) : rows.reduce((s, r) => s + r.oh, 0), 'ha', 'união das interseções das parcelas com a propriedade (Turf.js)');
      const pct = A.calc(R, 'Parte da propriedade certificada', cert / areaHa * 100, '%', 'área certificada ÷ área da propriedade');
      const semCert = A.calc(R, 'Área da propriedade sem parcela certificada', Math.max(0, areaHa - cert), 'ha', 'área da propriedade − área certificada');
      const imoveis = [...new Set(rows.map(r => r.imovel).filter(Boolean))];
      R.dados = {
        parcelas: rows.map(r => ({ parcela: r.codigo, imovel_incra: r.imovel, denominacao: r.nome, situacao_registro: r.situacao, status: r.status,
          aprovacao: r.aprovacao, matricula: r.registro, area_parcela_ha: +r.area.toFixed(4), area_na_propriedade_ha: +r.oh.toFixed(4), pct_da_parcela_na_propriedade: +(r.oh / r.area * 100).toFixed(2) })),
        imoveis_incra: imoveis,
        vizinhas_que_encostam: vizinhas.map(r => ({ parcela: r.codigo, imovel_incra: r.imovel, denominacao: r.nome, area_na_propriedade_ha: +r.oh.toFixed(4) })),
      };
      if (vizinhas.length) R.limitacoes.push(`${vizinhas.length} parcela(s) vizinha(s) só encostam na divisa (menos de 0,5 ha de diferença de traçado) e não foram contadas como parte da propriedade.`);
      const partes = [`${rows.length} parcela(s) certificada(s) no SIGEF tocam a propriedade, cobrindo ${A.fmtHa(cert)} (${A.fmtPct(pct)} do limite cadastrado).`];
      if (imoveis.length > 1) { partes.push(`As parcelas pertencem a ${imoveis.length} códigos de imóvel diferentes no INCRA.`); R.divergencias.push(`Parcelas de ${imoveis.length} imóveis diferentes do INCRA sobre a propriedade.`); }
      if (semCert / areaHa > 0.05) R.divergencias.push(`${A.fmtHa(semCert)} da propriedade não têm parcela certificada.`);
      const parciais = rows.filter(r => r.oh / r.area < 0.95 && r.area - r.oh > 1);
      if (parciais.length) R.divergencias.push(`${parciais.length} parcela(s) certificada(s) passam do limite cadastrado no AgroSat (ficam parcialmente fora).`);

      // comparação com o CAR (do agente do CAR, mesma geometria de referência)
      const car = ctx.car && ctx.car.proprio;
      if (car && uniao) {
        const ic = A.intersecao(car, uniao), coincide = ic ? A.haDe(ic) : 0, haCar = A.haDe(car);
        const pctCar = A.calc(R, 'Parte do CAR coberta pelo SIGEF', coincide / haCar * 100, '%', 'interseção (CAR × parcelas certificadas) ÷ área do CAR');
        A.calc(R, 'Área do CAR sem parcela certificada', Math.max(0, haCar - coincide), 'ha', 'área do CAR − interseção com o SIGEF');
        partes.push(`Comparando com o CAR ${ctx.car.codigo}: ${A.fmtPct(pctCar)} do CAR coincide com parcelas certificadas.`);
        if (pctCar < 90) R.divergencias.push(`Só ${A.fmtPct(pctCar)} do CAR coincide com o SIGEF: os limites declarados no CAR e os certificados no INCRA diferem.`);
        R.dados.comparacao_car = { car: ctx.car.codigo, pct_car_certificado: +pctCar.toFixed(2) };
      } else if (ctx.R.car) {
        R.limitacoes.push(ctx.R.car.situacao === 'fonte_indisponivel' || ctx.R.car.situacao === 'falha' ? 'Comparação com o CAR não feita: a consulta do CAR não foi concluída.' : 'Comparação com o CAR não feita: o CAR da propriedade não foi identificado.');
      }
      R.interpretacao = partes.join(' ');
      R.limitacoes.push('Certificação no SIGEF atesta que o georreferenciamento da parcela foi validado pelo INCRA; não comprova propriedade, posse nem domínio, que dependem da matrícula no cartório.');
      if (R.divergencias.length) R.recomendacoes.push('Conferir o limite cadastrado com os memoriais do SIGEF e a matrícula do imóvel.');

      R.evidencias.camadas.push(A.evidencia('Parcelas certificadas (SIGEF)', '#00e5ff', rows.map(r => r.ft), ft => ({ parcela: ft.properties.parcela_co || '', denominacao: ft.properties.nome_area || '' })));
      R.confianca = fonte.reserva ? 'media' : 'alta';
      R.situacao = (fonte.reserva || R.divergencias.length) ? 'concluido_com_ressalvas' : 'concluido';
    },
  });
})();
