# AgroSat Inteligência — análise do app atual e plano de implementação

Versão 15/12/2026. Plano para o pedido "AgroSat Inteligência" (agentes especialistas coordenados).
Regra geral: nada do que funciona hoje é removido ou trocado; os agentes reaproveitam as consultas existentes.

## 1. O que o AgroSat já tem (análise técnica)

**Tecnologia:** páginas HTML/JS sem framework (GitHub Pages), servidor-ponte no Cloudflare Workers
(`ponte/worker.js`, contorna bloqueios dos órgãos), Supabase (PostgreSQL + PostGIS, login, regras de acesso por
organização já testadas 18/18), robôs no GitHub Actions (Sicor mensal, base própria semanal).

**Onde ficam os dados hoje:** as fazendas ficam **só no aparelho** (`localStorage`, `agrosat.farms`). O banco já tem as
tabelas `farms`, `paddocks`, `satellite_observations`, `reports`, `audit_logs`, com separação por cliente, mas o app
ainda não grava nelas. Sem isso não há histórico compartilhado nem "base central".

**Consultas que já funcionam** (o relatório da fazenda roda 22 etapas em `farmscan.js → coletar()`):

| Agente pedido | Já existe | Arquivo / função | O que falta para virar "agente" |
| --- | --- | --- | --- |
| 01 CAR | sim | `dados.js carNaArea`, `carPorCodigo` (SICAR → base própria → IBAMA) | comparar polígono do CAR com o limite cadastrado (área fora/dentro, %), APP/RL declaradas quando a fonte trouxer |
| 02 PRODES | sim | `dados.js prodesNaArea`, `deterNaArea`, `prodes.js` (pixel a pixel) | área de interseção por ano em formato padrão; separar PRODES (desmatamento) de DETER (alerta) no texto |
| 03 SIGEF | sim | `dados.js sigefNaArea` (Infra S.A. → base própria → INCRA) | comparação SIGEF × CAR × limite |
| 04 Embargos | sim | `dados.js embargosNaArea` (PAMGIA → base própria → SISCOM) | já separa "dentro" de "próximo" (distância); falta padronizar |
| 05 NDVI/NDRE | sim | `app.js` (Sentinel-2, NDVI e NDRE por piquete, nuvens mascaradas), `cobertura.js` (12 meses), `imagem.js`, CBERS-4A/Esri | histórico salvo no banco (`satellite_observations`) e comparação entre datas no padrão |
| 06 Clima | parcial | `climatologia()` (Open-Meteo, 35 anos) | chuva mês a mês do ano corrente × média; INMET não está ligado; Open-Meteo precisa de plano pago para uso comercial |
| 07 Relevo | sim | `terreno.js` (SRTM ~30 m, classes Embrapa), `tresd.js` (3D) | áreas de atenção (declive alto + solo exposto) |
| 08 Pecuária de corte | sim | `lotacao.js` (capim, adubação, chuva, eficiência, UA/ha, balanço mês a mês) | pedir dados de campo que faltarem; marcar "estimativa condicionada" |
| 09 Crédito rural | sim | `credito.js` (Sicor/BCB, glebas cruzadas com o perímetro) | texto de limitação ("ausência não prova inexistência") |
| 10 Auditoria | não | — | novo: confere fonte, data, área, geometria, divergências |
| Coordenador | parcial | `coletar()` roda tudo em paralelo com limite de tempo e registra erro por etapa | estados padronizados, cruzamentos, diagnóstico, histórico |
| PDF | sim | `pdf.js` + página do relatório | relatórios por agente e por tema |

Também já existem e entram no diagnóstico: áreas protegidas, focos e áreas queimadas, bioma, uso do solo (MapBiomas),
vegetação nativa em 2008, idade da pastagem, solo, aptidão agrícola (Embrapa), entorno/água/infraestrutura, ANEEL.

## 2. Arquitetura proposta

```
inteligencia/
  nucleo.js        padrão de resultado, estados, fila, histórico
  coordenador.js   distribui, controla tempo, cruza, valida, monta o diagnóstico
  agentes/car.js, prodes.js, sigef.js, embargos.js, vegetacao.js, clima.js,
          relevo.js, pecuaria.js, credito.js, auditoria.js
  cruzamentos.js   os 6 cruzamentos pedidos
  central.js       tela "Central de Inteligência"
supabase/migrations/2026121500000X_inteligencia.sql  tabelas de análises e resultados
```

- **Cada agente é um módulo** com: `id`, nome, especialidade, ícone, fontes, `executar(propriedade)` (chama as funções
  que já existem) e `interpretar(dados)` (regras técnicas). Para criar um agente novo basta um arquivo e registrá-lo.
- **Resultado padrão** (os 14 campos pedidos): propriedade, agente, especialidade, objetivo, fontes (nome, endereço,
  data de referência da base), data/hora da consulta, dados, cálculos (com os números usados), interpretação,
  evidências (camadas do mapa), confiança, limitações, recomendações, situação.
- **Estados:** aguardando · em processamento · concluído · concluído com ressalvas · sem dados disponíveis ·
  fonte indisponível · falha na consulta · necessita de revisão. "Fonte indisponível" nunca vira "nada encontrado".
- **Geometria de referência:** cada análise guarda um código (hash) da geometria usada; se o limite mudar, as análises
  antigas continuam com a geometria delas (auditoria).
- **Cálculos** (áreas, interseções, médias) feitos por código (Turf/PostGIS), nunca pelo texto.
- **Onde roda:** no navegador, como hoje (as consultas aos órgãos já funcionam assim, pela ponte). Fila no próprio app:
  no máximo 4 consultas pesadas ao mesmo tempo. Resultados vão para o Supabase com as regras de acesso por organização.

## 3. Etapas (cada uma só conta como pronta depois de testada com dados reais)

| Etapa | Entrega | Mudança no banco |
| --- | --- | --- |
| 1 ✅ 15/12 | Núcleo (padrão, estados, fila) + coordenador rodando os agentes sobre as funções atuais, sem tela nova | não |
| 2 ✅ 15/12 | Base compartilhada: fazendas do aparelho sincronizadas com `farms` (com geometria e versão); tabelas novas `analises` e `resultados_agentes` | migrations 7–9 |
| 3 ✅ 15/12 | Agentes CAR, PRODES/DETER, SIGEF, embargos no padrão, com comparação de polígonos | não |
| 4 | Agentes vegetação (NDVI/NDRE com histórico salvo), clima, relevo | não |
| 5 | Agentes pecuária (pede dados de campo) e crédito rural | não |
| 6 | Auditoria + 6 cruzamentos + diagnóstico integrado | não |
| 7 | Tela "Central de Inteligência": painel, cartões dos 10 especialistas com situação e "executar de novo", diagnóstico, mapa com camadas, legenda, fonte e data | não |
| 8 | PDFs: por agente, ambiental, territorial, vegetação, clima, pecuário e completo | não |
| 9 | Testes: cada agente com fazenda real do MA, falha de fonte, duas fazendas ao mesmo tempo, separação de clientes, PDF, celular e computador | — |

A cópia de teste continua em `/beta`; o site dos clientes só recebe na Fase 12.

### Situação em 15/12

Etapas 1–3 prontas e testadas (registro completo em `docs/COMERCIAL.md`, fase 5i). Decisões do André: interpretações por
regras fixas (sem IA de linguagem por enquanto). Código em `inteligencia/` (`nucleo.js`, `coordenador.js`, `agentes/`).
Ainda sem tela: o coordenador é chamado por `AGI.executar(fazenda)`; a tela é a etapa 7.

## 4. Decisões que dependem do André

1. **Inteligência artificial de linguagem (ex.: Claude) para escrever as interpretações.** Sem ela, os agentes
   interpretam por regras técnicas fixas (limiares e textos de agrônomo/zootecnista), sem custo e sem risco de inventar.
   Com ela, o texto fica mais natural e cruza melhor os assuntos, mas tem custo por relatório e a chave precisa ficar
   num servidor (função do Supabase), nunca no site. Recomendação: regras primeiro; IA depois, só para redigir o
   diagnóstico a partir das evidências já calculadas.
2. **Plano do Supabase:** guardar histórico de análises exige o banco no ar; o gratuito pausa por falta de uso (14/12).
3. **Clima:** INMET não tem serviço aberto simples por coordenada; Open-Meteo precisa de plano pago para uso comercial.

## 5. Limites honestos

- Nenhum agente declara infração, domínio da terra ou pastagem degradada; só ocorrências, interseções e indícios.
- APP e reserva legal declaradas só aparecem quando a base do CAR consultada traz essas camadas (o SICAR público
  traz o perímetro; as camadas temáticas dependem do serviço estar no ar).
- Capacidade de suporte só como "estimativa condicionada" enquanto faltarem dados de campo.
