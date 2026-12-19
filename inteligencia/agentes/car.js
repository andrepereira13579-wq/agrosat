/* AGENTE 01 — ESPECIALISTA EM CAR (Cadastro Ambiental Rural).
   Consulta: carNaArea() (SICAR → base própria do AgroSat → cópia do IBAMA), já usada no relatório da fazenda.
   Compara o polígono do CAR com o limite cadastrado no AgroSat e aponta sobreposições com outros CAR. */
'use strict';
(function () {
  const A = window.AGI;
  // de onde veio a resposta (o CAR pode vir do órgão ou de uma cópia de reserva)
  function fonteCAR(fs, ctx) {
    if (fs._baseT) return { nome: 'Base própria do AgroSat (cópia do CAR do IBAMA/PAMGIA)', orgao: 'IBAMA (cópia semanal)', url: 'pamgia.ibama.gov.br', reserva: true,
      referencia: [fs._baseT.carga && 'carga do órgão de ' + A.dataBR(fs._baseT.carga), fs._baseT.baixado && 'copiada em ' + A.dataBR(fs._baseT.baixado)].filter(Boolean).join(', '), aviso: fs._reserva };
    if (fs.some(x => x.properties && x.properties._fonte === 'ibama') || /IBAMA/.test(fs._reserva || ''))
      return { nome: 'CAR nacional publicado pelo IBAMA (PAMGIA)', orgao: 'IBAMA', url: 'pamgia.ibama.gov.br', reserva: true, referencia: (fs._reserva.match(/carga de ([\d/]+)/) || [])[1] ? 'carga de ' + fs._reserva.match(/carga de ([\d/]+)/)[1] : 'data da carga não informada', aviso: fs._reserva };
    return { nome: 'SICAR — GeoServer público do CAR', orgao: 'Serviço Florestal Brasileiro', url: 'geoserver.car.gov.br', reserva: false, referencia: 'consulta ao vivo em ' + A.dataBR(new Date().toISOString()) };
  }
  const STATUS = { AT: 'Ativo', PE: 'Pendente', SU: 'Suspenso', CA: 'Cancelado' };
  const TIPO = { IRU: 'Imóvel rural', AST: 'Assentamento', PCT: 'Povos e comunidades tradicionais' };

  A.registrar({
    id: 'car', nome: 'Especialista em CAR', especialidade: 'Cadastro Ambiental Rural', icone: '📋',
    descricao: 'Identifica o CAR da propriedade, situação, área declarada, sobreposições e diferenças entre o polígono do CAR e o limite cadastrado.',
    objetivo: 'Identificar o cadastro ambiental da área e comparar o polígono declarado com o limite cadastrado no AgroSat.',
    async executar(ctx, R) {
      const { F, areaHa, bbox } = ctx.geo;
      let fs;
      try { fs = await carNaArea(bbox, ctx.uf); }
      catch (e) {
        R.fontes.push({ nome: 'SICAR, base própria e cópia do IBAMA', orgao: 'SFB / IBAMA', reserva: false, situacao: 'falhou', erro: e.message });
        R.situacao = 'fonte_indisponivel'; R.confianca = 'nao_se_aplica';
        R.interpretacao = `Nenhuma das fontes do CAR respondeu (${e.message}). Não é possível afirmar se a área tem ou não CAR.`;
        R.recomendacoes.push('Repetir a consulta mais tarde ou consultar o recibo do CAR com o produtor.');
        return;
      }
      const fonte = fonteCAR(fs, ctx); R.fontes.push(Object.assign(fonte, { situacao: 'ok' }));
      if (fonte.aviso) R.limitacoes.push(fonte.aviso);
      A.calc(R, 'Área da propriedade (limite cadastrado no AgroSat)', areaHa, 'ha', 'área geodésica do polígono (Turf.js)');

      const rows = fs.map(ft => {
        const p = ft.properties || {}, inter = A.intersecao(F, ft), oh = inter ? A.haDe(inter) : 0;
        return { ft, inter, oh, cod: p.cod_imovel || '—', st: p.status_imovel || '', declarada: +p.area || +p.num_area || null, desenho: A.haDe(ft),
          tipo: p.tipo_imovel || '', mun: p.municipio || p.nom_munici || '', mf: +(p.mod_fiscal || p.m_fiscal) || null,
          criado: p.dat_criacao || p.data_criacao || null, atualizado: p.dat_atualizacao || null, cond: p.condicao || p.des_condic || '' };
      }).filter(r => r.oh > 0.01).sort((a, b) => b.oh - a.oh);

      if (!rows.some(r => r.oh >= 0.5 || r.cod === ctx.f.car)) {   // nada além de vizinhos encostando na divisa
        R.situacao = fonte.reserva ? 'concluido_com_ressalvas' : 'sem_dados'; R.confianca = fonte.reserva ? 'media' : 'alta';
        R.dados = { encontrados: 0, vizinhos_que_encostam: rows.map(r => ({ codigo: r.cod, area_na_propriedade_ha: +r.oh.toFixed(4) })) };
        R.interpretacao = `A consulta ao ${fonte.nome} não encontrou nenhum CAR sobre a área. A ausência na base pública não prova que o imóvel não tenha cadastro (pode estar em análise, com outro desenho ou fora da cópia consultada).`;
        R.recomendacoes.push('Pedir ao produtor o recibo de inscrição no CAR e conferir o número.', 'Se não houver CAR, a inscrição é obrigatória para todo imóvel rural (Lei 12.651/2012).');
        return;
      }

      // CAR da propriedade: o número informado no cadastro ou o que cobre a maior parte da área
      let proprio = ctx.f.car ? rows.find(r => r.cod === ctx.f.car) : null, porCodigo = !!proprio;
      if (!proprio && rows[0].oh / areaHa > 0.5) proprio = rows[0];
      const outros = rows.filter(r => r !== proprio && r.oh >= 0.5);
      const vizinhos = rows.filter(r => r !== proprio && r.oh < 0.5);   // só encostam na divisa (diferença de traçado)
      R.dados = {
        encontrados: rows.length,
        car_informado: ctx.f.car || null, car_informado_encontrado: ctx.f.car ? porCodigo : null,
        proprio: proprio ? { codigo: proprio.cod, situacao: STATUS[proprio.st] || proprio.st || 'não informada', tipo: TIPO[proprio.tipo] || proprio.tipo || null,
          municipio: proprio.mun || null, modulos_fiscais: proprio.mf, area_declarada_ha: proprio.declarada, area_desenho_ha: +proprio.desenho.toFixed(4),
          inscricao: proprio.criado, atualizacao: proprio.atualizado, condicao: proprio.cond || null, identificado_por: porCodigo ? 'número informado no cadastro' : 'maior sobreposição com a área' } : null,
        vizinhos_que_encostam: vizinhos.map(r => ({ codigo: r.cod, area_na_propriedade_ha: +r.oh.toFixed(4) })),
        sobrepostos: outros.map(r => ({ codigo: r.cod, situacao: STATUS[r.st] || r.st || '', tipo: TIPO[r.tipo] || r.tipo || '', area_na_propriedade_ha: +r.oh.toFixed(4), pct_da_propriedade: +(r.oh / areaHa * 100).toFixed(2) })),
      };
      if (ctx.f.car && !porCodigo) R.divergencias.push(`O CAR informado no cadastro (${ctx.f.car}) não aparece sobre o limite da propriedade.`);

      const partes = [];
      if (proprio) {
        const dentro = Math.min(proprio.oh, areaHa);
        A.calc(R, 'Área declarada no CAR', proprio.declarada, 'ha', 'campo de área do cadastro (declaração do proprietário)');
        A.calc(R, 'Área do desenho do CAR', proprio.desenho, 'ha', 'área geodésica do polígono do CAR (Turf.js)');
        A.calc(R, 'Interseção CAR × propriedade', dentro, 'ha', 'interseção dos polígonos (Turf.js)');
        const pctProp = A.calc(R, 'Parte da propriedade coberta pelo CAR', dentro / areaHa * 100, '%', 'interseção ÷ área da propriedade');
        const pctCar = A.calc(R, 'Parte do CAR dentro do limite da propriedade', dentro / proprio.desenho * 100, '%', 'interseção ÷ área do desenho do CAR');
        const foraCar = A.calc(R, 'Área da propriedade fora do CAR', Math.max(0, areaHa - dentro), 'ha', 'área da propriedade − interseção');
        const carFora = A.calc(R, 'Área do CAR fora do limite da propriedade', Math.max(0, proprio.desenho - dentro), 'ha', 'área do CAR − interseção');
        partes.push(`O CAR ${proprio.cod} (${STATUS[proprio.st] || 'situação não informada'}${proprio.mun ? ', ' + proprio.mun : ''}) foi identificado ${porCodigo ? 'pelo número informado no cadastro' : 'pela maior sobreposição com a área'} e cobre ${A.fmtPct(pctProp)} da propriedade; ${A.fmtPct(pctCar)} do desenho do CAR está dentro do limite cadastrado.`);
        if (proprio.declarada && Math.abs(proprio.declarada - proprio.desenho) / proprio.declarada > 0.05)
          R.divergencias.push(`Área declarada no CAR (${A.fmtHa(proprio.declarada)}) difere em mais de 5% da área do desenho do próprio CAR (${A.fmtHa(proprio.desenho)}).`);
        if (foraCar / areaHa > 0.05) R.divergencias.push(`${A.fmtHa(foraCar)} (${A.fmtPct(foraCar / areaHa * 100)}) da propriedade ficam fora do CAR.`);
        if (carFora / proprio.desenho > 0.05) R.divergencias.push(`${A.fmtHa(carFora)} do CAR ficam fora do limite cadastrado no AgroSat.`);
        if (['SU', 'CA'].includes(proprio.st)) R.divergencias.push(`O CAR está ${STATUS[proprio.st].toLowerCase()} na base consultada.`);
        if (proprio.st === 'PE') R.limitacoes.push('CAR pendente: o cadastro tem pendências a resolver no SICAR.');
      } else {
        partes.push(`Nenhum CAR cobre a maior parte da área (o maior cobre ${A.fmtPct(rows[0].oh / areaHa * 100)}).`);
        R.divergencias.push('Nenhum CAR cobre a maior parte do limite cadastrado.');
      }
      const sob = outros;
      if (vizinhos.length) R.limitacoes.push(`${vizinhos.length} CAR vizinho(s) só encostam na divisa (menos de 0,5 ha de diferença de traçado) e não foram considerados sobreposição.`);
      if (sob.length) {
        const soma = A.uniao(sob.map(r => r.inter));
        const haSob = A.calc(R, 'Área da propriedade sobreposta por outros CAR', soma ? Math.min(A.haDe(soma), areaHa) : sob.reduce((s, r) => s + r.oh, 0), 'ha', 'união das interseções dos outros CAR com a propriedade (Turf.js)');
        partes.push(`${sob.length} outro(s) CAR se sobrepõe(m) à propriedade, somando ${A.fmtHa(haSob)}.`);
        R.divergencias.push(`${sob.length} outro(s) CAR sobreposto(s) à propriedade (${A.fmtHa(haSob)}).`);
      }
      R.interpretacao = partes.join(' ');
      R.limitacoes.push('A base pública do CAR traz o perímetro e a situação; APP, reserva legal declarada e resultado da análise do órgão estadual não vêm nesta consulta (dependem das camadas temáticas do SICAR ou do demonstrativo do imóvel).',
        'O CAR é declaratório: área e limites são informados pelo proprietário e podem não ter sido analisados pelo órgão ambiental.');
      if (R.divergencias.length) R.recomendacoes.push('Conferir o limite cadastrado no AgroSat com o desenho do CAR e com o georreferenciamento (SIGEF), e retificar o que estiver errado.');
      if (sob.length) R.recomendacoes.push('Verificar os CAR sobrepostos no SICAR; sobreposição costuma gerar pendência na análise do cadastro.');
      R.recomendacoes.push('Obter o demonstrativo do CAR no SICAR para conferir APP, reserva legal e situação da análise.');

      R.evidencias.camadas.push(A.evidencia('Limite da propriedade (AgroSat)', '#ffffff', [F]));
      if (proprio) R.evidencias.camadas.push(A.evidencia('CAR da propriedade', '#ffd400', [proprio.ft], () => ({ codigo: proprio.cod, situacao: STATUS[proprio.st] || proprio.st })));
      if (outros.length) R.evidencias.camadas.push(A.evidencia('Outros CAR sobrepostos', '#ff8a00', outros.map(r => r.ft), ft => ({ codigo: ft.properties.cod_imovel, situacao: STATUS[ft.properties.status_imovel] || ft.properties.status_imovel })));
      ctx.car = { proprio: proprio ? proprio.ft : null, codigo: proprio ? proprio.cod : null };   // para SIGEF, PRODES e embargos

      R.confianca = fonte.reserva ? 'media' : (proprio && porCodigo ? 'alta' : 'media');
      R.situacao = (fonte.reserva || R.divergencias.length) ? 'concluido_com_ressalvas' : 'concluido';
    },
  });
})();
