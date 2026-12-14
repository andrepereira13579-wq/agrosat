# AgroSat comercial — registro do desenvolvimento

Branch de trabalho: `feature/agrosat-comercial`. A `main` continua sendo a versão publicada
(https://andrepereira13579-wq.github.io/agrosat/) e não recebe nada desta branch até a Fase 12.

Ponto de backup: commit `a41c374` da `main` (22/11/2026), estado publicado antes do início.
Para voltar a ele a qualquer momento: `git checkout a41c374`.
Auditoria completa (Fase 1): documento "AgroSat — Fase 1: Auditoria do repositório".

## Decisões
| Data | Decisão |
| --- | --- |
| 22/11/2026 | Banco: Supabase (PostgreSQL + PostGIS), projeto separado do Agente de IA do ATeG |
| 22/11/2026 | Pagamentos: geridos por plataforma, no mesmo modelo do Agente de IA do ATeG (licença emitida/renovada pelo administrador); integração automática com gateway fica para depois |
| 01/12/2026 | Projeto Supabase do AgroSat em outra conta Supabase (a conta atual está no limite de 2 projetos gratuitos) |
| pendente | Repositório privado e nova hospedagem |
| pendente | Limpeza do histórico (KMLs de clientes em commits antigos) |
| pendente | Supabase gratuito pausa o projeto depois de dias sem uso (aconteceu em 14/12): antes de clientes reais, passar para plano pago ou garantir uso diário |
| pendente | Clima (Open-Meteo) e mapa de fundo (Esri): pagar ou trocar por fonte livre para uso comercial |

## Fases
| Fase | Situação | Notas |
| --- | --- | --- |
| 1. Auditoria | concluída 22/11 | sem mudança de código |
| 2. Backup e branch | concluída 22/11 | esta branch; ponto de backup `a41c374` |
| 3. Banco e segurança | concluída 01/12 | projeto Supabase `agrosat` (ref `ywlwdfvlilsgcxsaftkp`, São Paulo, conta andrespzoot@gmail.com); migrations 1–4 aplicadas; teste de isolamento 18/18 OK e desfeito; avisos restantes do verificador são intencionais (funções das regras de acesso, só para usuário logado, respondem só sobre ele mesmo) |
| 4. Usuários | em teste 01/12 (cópia em /beta; André cadastrado e marcado como administrador, licença Empresarial sem vencimento; migration 5: admin só pelo acesso direto ao banco) | `conta.js` + `lib/supabase.js` (supabase-js 2.120.0): entrar, criar conta (com aceite dos termos), recuperar e trocar senha, criação da organização com teste grátis, aviso de licença e menu da conta. Testado no navegador com servidor simulado (13/13). Falta no painel do Supabase: URL do site e redirecionamentos; e-mail próprio (SMTP) para clientes |
| 5. Planos e licenças | em teste 05/12 | migration 6 (funções do painel: criar cliente, renovar, situação, plano, ajustes, pagamento, estorno, lista) aplicada; teste no banco 8/8 OK e desfeito; `admin.html` (painel, clientes, pagamentos com CSV, planos com preço e recursos, configurações) testado no navegador com servidor simulado. Cliente cadastrado pelo administrador entra direto na licença ao criar a conta com o mesmo e-mail |
| 5a. Visual do painel de licenças | em teste 14/12 | só aparência do `admin.html` (CSS e marcação; nenhuma regra, chamada ao banco ou migration mudou): paleta igual à do app, cabeçalho com marca e conta, abas sublinhadas, título por tela, indicadores com receita em destaque, tabelas com valores alinhados e prazo de vencimento colorido, etiquetas de situação, gaveta de detalhe com cabeçalho fixo e resumo em blocos (fecha com Esc), recursos dos planos como etiquetas, mensagens para listas vazias, ajustes para celular. Teste com servidor simulado, roteiro completo (entrar, filtros, renovar, pagamento, cancelar sem motivo, suspender, mudar plano, ajustes, estorno, novo cliente, filtro por mês, CSV, salvar plano, configurações, sair) no computador (1366 px) e no celular (390 px), na versão antiga e na nova: 52 chamadas ao banco idênticas (só muda o horário do pagamento), CSV idêntico, nenhum erro no console. Repetido na cópia montada por `montar_beta.sh`: mesmo resultado. Nenhum .js/.css mudou, então `?v=` e versão do rodapé do `index.html` continuam 202612012030. Publicado em /beta em 14/12 (commit `76f3273` na main, só `beta/admin.html` mudou; publicação do GitHub Pages concluída com sucesso) |
| 5b. Logo nova | em teste 14/12 | logo oficial (imagem enviada pelo André) no cabeçalho do app e do painel de licenças e nas telas de entrar (`logo-topo.webp` 360 px, `logo.webp` 900 px, fundo transparente); ícones do app (`icone-192.png`, `icone-512.png`, também usados como favicon) refeitos com o símbolo da logo (montanha, folha e lavoura) sobre o fundo escuro do app. `montar_beta.sh` passa a copiar `logo*.webp`. Versão 202612141400 (`?v=` e rodapé). Teste: painel de licenças com servidor simulado, roteiro completo no computador e no celular, 52 chamadas ao banco iguais às da versão anterior, CSV igual, nenhum erro; app (`index.html`) abre a tela de entrar com a logo e o cabeçalho com a logo, sem erros no console, no computador e no celular. Publicado em /beta em 14/12 (commit `0093720` na main, só arquivos de `beta/`) |
| 5c. Tela verde no /beta | corrigido 14/12 | causa: o projeto Supabase `agrosat` estava pausado (plano gratuito pausa por falta de uso); o app esperava o servidor sem mostrar nada. Projeto reativado em 14/12. `conta.js`: enquanto abre a conta mostra a logo e "Conectando ao servidor…"; sem resposta em 15 s (ou com erro) avisa e mostra "Tentar de novo". Versão 202612141500. Teste com servidor simulado: servidor que não responde (aviso depois de 15 s; "Tentar de novo" volta a conectar), sem conta (tela de entrar), com conta (abre o app), sem erros no console |
| 6–12 | — | |
