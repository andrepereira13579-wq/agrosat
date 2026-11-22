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
| pendente | Repositório privado e nova hospedagem |
| pendente | Limpeza do histórico (KMLs de clientes em commits antigos) |
| pendente | Clima (Open-Meteo) e mapa de fundo (Esri): pagar ou trocar por fonte livre para uso comercial |

## Fases
| Fase | Situação | Notas |
| --- | --- | --- |
| 1. Auditoria | concluída 22/11 | sem mudança de código |
| 2. Backup e branch | concluída 22/11 | esta branch; ponto de backup `a41c374` |
| 3. Banco e segurança | a iniciar | migrations em `supabase/migrations/` |
| 4–12 | — | |
