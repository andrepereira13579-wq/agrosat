/* AgroSat — idade de ABERTURA da área pelo PRODES (alternativa quando o MapBiomas está fora do ar).
   O PRODES diz em que ano a vegetação nativa foi suprimida. Isso dá há quanto tempo a área está aberta,
   NÃO há quantos anos é pasto (a área pode ter sido lavoura, ter sido reformada ou ter regenerado).
   A idade da pastagem precisa (anos seguidos como pasto) continua sendo a do MapBiomas, sempre que ele responde. */
'use strict';

const ABERTURA = [
  { k: 'antiga', nome: 'Aberta antes de 2008 (desmatamento antigo do PRODES)', curto: 'antes de 2008', cor: '#8d6e63', min: -Infinity, max: 2007 },
  { k: 'a0815', nome: 'Aberta de 2008 a 2015', curto: '2008–2015', cor: '#e0a030', min: 2008, max: 2015 },
  { k: 'a1619', nome: 'Aberta de 2016 a julho/2019', curto: '2016–2019', cor: '#f07b2b', min: 2016, max: 2019 },
  { k: 'a2020', nome: 'Aberta depois de 31/07/2019', curto: 'após 2019', cor: '#d64a3b', min: 2020, max: Infinity },
];

// prodes = saída de prodesNaArea (lista com ._prodes). Usa só o que está dentro do limite F.
function idadeAberturaDe(F, prodes) {
  if (!prodes || (!prodes.length && prodes._prodes && prodes._prodes.situacao === 'indisponivel')) throw new Error('PRODES indisponível agora');
  const an = prodesAnalise(F, prodes, prodes._prodes || {});
  const faixa = r => r.tipo === 'acumulado' ? ABERTURA[0] : ABERTURA.find(c => r.ano >= c.min && r.ano <= c.max) || ABERTURA[0];
  const grupos = ABERTURA.map(c => ({ ...c, partes: [] }));
  for (const r of an.rows) grupos.find(g => g.k === faixa(r).k).partes.push(r);
  let uniTot = null;
  const classes = grupos.map(g => {
    let u = null; for (const r of g.partes) { try { u = u ? turf.union(u, r.inter) : r.inter; } catch (e) { } }
    if (u) { try { uniTot = uniTot ? turf.union(uniTot, u) : u; } catch (e) { } }
    const haG = u ? turf.area(u) / 1e4 : 0;
    const anos = [...new Set(g.partes.filter(r => r.tipo !== 'acumulado').map(r => r.ano))].sort();
    return { k: g.k, nome: g.nome, curto: g.curto, cor: g.cor, ha: haG, pct: haG / an.areaHa * 100, anos, feats: u ? [u] : [] };
  });
  const aberto = uniTot ? turf.area(uniTot) / 1e4 : 0;
  const situ = prodes._prodes && prodes._prodes.situacao;
  return {
    areaHa: an.areaHa, abertoHa: aberto, semRegistroHa: Math.max(0, an.areaHa - aberto), classes,
    origem: prodes._prodes && prodes._prodes.camadas && prodes._prodes.camadas.some(c => c.situacao === 'base') ? 'base própria do AgroSat (cópia do PRODES)' : 'PRODES/INPE ao vivo',
    parcial: situ === 'parcial',
    fonte: 'PRODES/INPE (Amazônia Legal e Cerrado)',
  };
}

const NOTA_ABERTURA = 'Alternativa usada porque o MapBiomas (série de uso do solo desde 1985, que mede há quantos anos cada ponto é pasto) não respondeu. Aqui a idade é a da ABERTURA: o ano em que o PRODES mapeou a supressão da vegetação nativa. Diz há quanto tempo a área está aberta, não há quantos anos é pasto: a área pode ter sido lavoura, reformada ou ter regenerado. "Sem registro no PRODES" é vegetação nativa remanescente, área não florestal ou aberta antes do início do mapeamento sem registro. Para o número preciso, gere de novo quando o MapBiomas voltar.';

function resumoAbertura(I) {
  const c = I.classes.filter(x => x.ha >= 0.05);
  if (!c.length) return `Nenhuma abertura registrada pelo PRODES dentro da área (${fmt(I.areaHa, 1)} ha).`;
  return `Idade de abertura pelo PRODES: ${c.map(x => `${x.curto} ${fmt(x.ha, x.ha < 10 ? 1 : 0)} ha`).join(' · ')}; sem registro no PRODES ${fmt(I.semRegistroHa, 0)} ha.`;
}
