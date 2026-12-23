/* AgroSat — aviso preventivo de crédito rural (regra do CMN sobre o PRODES).
   Os bancos verificam se houve supressão de vegetação nativa no imóvel depois de 31/07/2019, pela lista
   do MMA feita a partir do PRODES/INPE. Início da verificação conforme o porte (Res. CMN 5.193/2024,
   5.268/2025 e 5.303/2026): acima de 15 módulos fiscais em 04/01/2027; de 4 a 15 em 01/07/2027;
   até 4 em 03/01/2028. É um ALERTA: quem decide é o banco, e a supressão pode ter sido autorizada. */
'use strict';

const CMN_PRODES = {
  marco: '2019-07-31',
  primeiroAno: 2020,                 // ano PRODES 2020 = agosto/2019 a julho/2020
  fases: [
    { ate: Infinity, min: 15, data: '2027-01-04', porte: 'com mais de 15 módulos fiscais' },
    { ate: 15, min: 4, data: '2027-07-01', porte: 'com mais de 4 e até 15 módulos fiscais' },
    { ate: 4, min: 0, data: '2028-01-03', porte: 'com até 4 módulos fiscais' },
  ],
  fonte: 'Resoluções CMN 5.193/2024, 5.268/2025 e 5.303/2026 (Manual de Crédito Rural); lista do MMA a partir do PRODES/INPE',
};

function faseCMN(mf) {
  if (!Number.isFinite(mf) || mf <= 0) return null;
  return mf > 15 ? CMN_PRODES.fases[0] : mf > 4 ? CMN_PRODES.fases[1] : CMN_PRODES.fases[2];
}
const _dBRiso = s => s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4);

// an = resultado de prodesAnalise; mf = módulos fiscais do CAR (pode ser NaN); hoje = 'AAAA-MM-DD'
function avisoCreditoRural(an, mf, hoje) {
  hoje = hoje || new Date().toISOString().slice(0, 10);
  const fase = faseCMN(mf);
  const quando = fase
    ? `Imóvel ${fase.porte} (${fmt(mf, 2)} MF no CAR): ${hoje >= fase.data ? `os bancos já verificam desde ${_dBRiso(fase.data)}` : `os bancos passam a verificar a partir de <b>${_dBRiso(fase.data)}</b>`}.`
    : 'Módulos fiscais não encontrados no CAR. Calendário: acima de 15 MF a partir de 04/01/2027; de 4 a 15 MF em 01/07/2027; até 4 MF em 03/01/2028.';
  if (!an) return { nivel: 'erro', resumo: 'Sem dados do PRODES agora; não dá para avaliar o aviso de crédito. ' + quando, detalhes: '' };
  const pos = an.rows.filter(r => (r.tipo === 'incremento' || r.tipo === 'residuo') && r.ano >= CMN_PRODES.primeiroAno);
  let uni = null; for (const r of pos) { try { uni = uni ? turf.union(uni, r.inter) : r.inter; } catch (e) { } }
  const haPos = uni ? turf.area(uni) / 1e4 : 0;
  const nota = `<p class="hint">Fonte da regra: ${CMN_PRODES.fonte}. O ano PRODES vai de agosto a julho, por isso entram os anos PRODES de ${CMN_PRODES.primeiroAno} em diante. A lista usada pelos bancos é a do MMA (pode diferir em detalhe desta consulta, por exemplo em polígonos pequenos). Se a supressão teve autorização (ASV) ou outra comprovação aceita, o banco pode liberar: leve os documentos. Vale para o crédito rural com recursos controlados e direcionados (por exemplo Pronaf, Pronamp, linhas com juros equalizados, poupança rural e LCA); crédito com recursos livres não entra nesta regra. Isto é um alerta preventivo; confirme com o banco.</p>`;
  if (!pos.length || haPos < 0.01) {
    if (an.semCobertura) return { nivel: 'erro', resumo: `Não dá para avaliar o aviso de crédito aqui: ${prodesSemCoberturaTxt(an.semCobertura)} ${quando}`, detalhes: nota };
    return { nivel: 'ok', resumo: `Nenhum desmatamento do PRODES depois de 31/07/2019 dentro da área. ${quando}`, detalhes: nota, pos: 0 };
  }
  const anos = {}; pos.forEach(r => { anos[r.ano] = (anos[r.ano] || 0) + r.ha; });
  const vigente = fase && hoje >= fase.data;
  const resumo = `<b>${pos.length} ocorrência(s) de desmatamento do PRODES depois de 31/07/2019</b> dentro da área, somando ${fmt(haPos, haPos < 10 ? 2 : 1)} ha (anos PRODES ${Object.keys(anos).sort().join(', ')}). ${quando} Sem comprovação de que a supressão foi legal, o crédito rural com recursos controlados ou direcionados (Pronaf, Pronamp, poupança rural, LCA) pode ser negado.`;
  const detalhes = tabela(['Ano PRODES', 'Tipo', 'Área na fazenda', 'Data da imagem'],
    pos.slice().sort((a, b) => a.ano - b.ano).map(r => [r.ano, r.tipo === 'residuo' ? 'Resíduo' : 'Incremento', fmt(r.ha, 2) + ' ha', r.data_imagem ? dBR(r.data_imagem) : '—'])) + nota;
  return { nivel: vigente ? 'grave' : 'alerta', resumo, detalhes, pos: haPos };
}

// módulos fiscais do CAR que corresponde à fazenda
function mfDoCar(feats, F, f) {
  if (!feats || !feats.length) return NaN;
  const areaF = turf.area(F) / 1e4;
  const rows = feats.map(ft => ({ p: ft.properties || {}, oh: interHa(F, ft) })).filter(r => r.oh > 0.01).sort((a, b) => b.oh - a.oh);
  const pr = (f && f.car && rows.find(r => pick(r.p, 'cod_imovel') === f.car)) || rows.find(r => r.oh / areaF > 0.8);
  return pr ? +pick(pr.p, 'm_fiscal', 'mod_fiscal', 'modulos_fiscais', 'num_modulo_fiscal', 'qtd_modulo_fiscal') || NaN : NaN;
}
