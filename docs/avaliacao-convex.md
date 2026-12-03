# Avaliação do Convex como backend

Avaliação pedida na #231. Nada foi migrado nem instalado. Fontes do Convex consultadas em 2026-12-03 (lista no fim). Onde um número é estimativa ou dedução, o texto diz.

## Resumo

Recomendação: não adotar. Prioridade sugerida: Low.

O Convex daria assinaturas reativas, cron e funções com transação sem código de infraestrutura. Para o Wayboo, isso resolve pouco. O único ponto com atualização periódica no app é a lista de alertas, que hoje faz polling a cada 60 s. Em troca, a migração quebraria três coisas que o projeto já tem:

1. A promessa do self-host de que nada sai da máquina passa a depender de desligar o beacon, de um segundo backend e de um passo de deploy de funções com a CLI do Convex.
2. As garantias de `docs/privacidade.md` (rastro apagado `GPS_RETENTION_HOURS` horas depois do fim da viagem, exclusão numa transação, exportação completa) deixam de valer como estão escritas.
3. No Convex Cloud, os dados iriam para a região escolhida (EUA, Irlanda, Austrália ou Canadá). Nenhuma fica na América do Sul, e o DPA não cita a LGPD.

## Como o backend funciona hoje

- API Fastify com SQLite embutido (`node:sqlite`, WAL) em `apps/api/src/db.ts`: 16 tabelas, um processo, um arquivo no volume. A API tem cerca de 4.050 linhas em `apps/api/src` e 3.300 linhas de teste em `apps/api/test`.
- O app grava GPS a 1 Hz com deslocamento mínimo de 2 m (`apps/mobile/src/lib/location.ts:74`, `backgroundLocation.ts:50`) e envia um lote a cada 15 s (`FLUSH_EVERY_MS` em `apps/mobile/src/lib/navigation.ts:59`).
- Com o opt-in coletivo, cada lote relê até 20 min de amostras da viagem e o plano, mede os trechos terminados e grava em `live_obs` (`recordLiveTraffic` em `apps/api/src/services/trips.ts:160`).
- O plano carrega as estatísticas por trecho com `seg IN (...)` em blocos de 400 (`loadStats`), para o usuário e para o agregado, e as observações ao vivo dos mesmos trechos.
- Alertas usam caixa de latitude e longitude (`alertsInBox`, índice `alerts_geo`). O app consulta a cada 60 s (`apps/mobile/src/app/index.tsx:177`).
- Retenção: uma rodada ao subir e a cada hora apaga rastro, planos, alertas expirados, rotas de rotina e `live_obs` vencidas (`purgeExpiredTraces`). Exportar e apagar percorrem a mesma lista `USER_TABLES`. A exclusão roda numa transação (`deleteUserData`). A exportação (`exportUserData`) não abre transação, mas lê as tabelas em sequência síncrona num só processo, então nenhuma escrita entra entre as leituras.

## O que o Convex resolveria

| Recurso | Ganho no Wayboo |
| --- | --- |
| Consultas reativas | Alertas e o fator "Trânsito agora" atualizariam sem polling. É o único ganho visível no app hoje. A assinatura só roda de novo quando há escrita no banco. Um alerta que expira e o peso do ao vivo que cai com o tempo mudam sem escrita, então seria preciso também passar o tempo como argumento arredondado ou gravar a expiração com uma função agendada. |
| Funções com transação | Já temos `transaction()` no SQLite. O ganho é zero. |
| Agendamento | `crons.hourly` substituiria o `setInterval` de `server.ts`. Ganho pequeno. |
| Auth | Há dois caminhos, e nenhum reduz trabalho. O Convex Auth v1 tem o provedor `Anonymous`, que cria usuário e sessão sem dado nenhum. O v2, a versão estável atual, não o lista, e o v1 recebe só correções de segurança. O próprio guia avisa que ele deixa qualquer cliente gravar no banco e sugere CAPTCHA, e a CLI do Convex Auth ainda não configura deployments self-hosted. Além disso, trocar de provedor criaria novas identidades: manter os usuários atuais (`legacyUserId`, `deleted_users`, revogação de aparelho) exigiria vinculação própria. O outro caminho é manter o token de aparelho e emitir JWT próprio (RS256 ou ES256, com JWKS e `aud`). |
| Escala horizontal | Não é necessidade hoje: a API de teste roda no plano Free do Railway. |

Os limites ajustáveis em tempo real da #225 não precisam de reatividade. O critério de aceite pede que a mudança valha "na próxima requisição", e uma leitura no SQLite a cada pedido já faz isso.

## O que pioraria

- O runtime padrão de queries e mutations tem só alguns módulos do Node, sem `fetch`. `Date.now()` fica congelado durante cada execução, e `Math.random` usa semente do Convex para a função ser determinística. O planejamento chama Valhalla, Open-Meteo e o provedor de IA, então viraria action, com `runQuery` e `runMutation` separados e sem uma transação única.
- Query e mutation têm 1 s de código do usuário. As transações têm limites de 32.000 documentos lidos, 16.000 escritos e 4.096 intervalos de índice.
- Os intervalos de índice pesam no plano. Cada trecho vira um intervalo para o usuário, outro para o agregado e outro para o ao vivo. Por dedução, um plano com mais de cerca de 1.300 trechos somando as alternativas passa de 4.096 e precisaria ser dividido. Não medimos quantos trechos tem uma rota longa.
- `DELETE /me` numa mutation passaria de 16.000 escritas para um usuário com muitas linhas em `stats`. A exclusão teria de ser paginada em várias mutations agendadas, e a gravação em `deleted_users` precisaria vir primeiro. Hoje é uma transação só (`deleteUserData`).
- `GET /me/export` teria o mesmo problema com o limite de leitura (16 MiB e 32.000 documentos por query). A exportação viraria uma action que junta páginas, sem um retrato consistente. O retorno de uma action também é limitado a 16 MiB. Uma HTTP action pode responder até 100 MiB, com streaming. Exportações maiores precisariam sair em partes.
- Índices aceitam só um intervalo, depois das igualdades. A caixa de alertas não cabe num índice composto de latitude e longitude. A saída seria o componente geoespacial, que o próprio README chama de beta, ou um campo de geohash.

## Self-host

O backend é aberto (`get-convex/convex-backend`), sob a FSL-1.1 com conversão para Apache-2.0 dois anos após cada versão. O uso interno é permitido. Fica proibido só oferecer um serviço que concorra com o Convex. O guia do Wayboo não esbarra nisso.

O que mudaria no `docker-compose.yml`:

| Item | Hoje | Com Convex self-hosted |
| --- | --- | --- |
| Contêineres da API | 1 (`api`) | `convex-backend` (portas 3210 e 3211), `convex-dashboard` opcional (6791) e, provavelmente, o Fastify ou um proxy para Valhalla, Photon e IA |
| Banco | SQLite no volume `api` | SQLite no volume `/convex/data` (padrão), ou Postgres 17 ou MySQL 8 criados à mão |
| Memória e disco | sem número próprio | o Convex não publica requisitos de hardware |
| Deploy do código | a imagem já traz tudo | `npx convex deploy` com `CONVEX_SELF_HOSTED_URL` e a admin key gerada por `generate_admin_key.sh`, depois de cada atualização |
| Atualização | trocar a imagem | exportar antes (`npx convex export`); as migrações internas rodam ao subir e "may not work smoothly" em casos raros, segundo o guia |
| Chamadas externas | só clima e IA, se configurados | também o beacon de uso, desligado com `DISABLE_BEACON=true` |
| Gateway | uma rota `api` | duas origens (`CONVEX_CLOUD_ORIGIN` para o cliente e `CONVEX_SITE_ORIGIN` para HTTP actions) |

O próprio guia diz "Self hosting is not for everyone" e recomenda Postgres ou MySQL gerenciado para produção com uptime garantido. O suporte é pelo Discord, sem SLA. O self-host continua possível, mas fica mais pesado que o atual, e o app passaria a precisar de duas URLs ou de regras de rota no Caddy.

## Privacidade e LGPD

### Onde os dados ficam no Convex Cloud

- Regiões, todas na AWS: `us-east-1` (preço padrão), `eu-west-1`, `ap-southeast-2` e `ca-central-1` (30% a mais). Não há região na América do Sul. A região não muda depois de criada.
- Subprocessador dos dados: AWS, na região escolhida. Os outros da lista (Datadog, Sentry, PostHog, OpenRouter e mais) são ferramentas da própria Convex. A lista não diz quais recebem dados do cliente.
- O DPA cobre GDPR, CCPA, UK GDPR, FADP e a lei da Virgínia, com as SCCs da União Europeia. A LGPD não aparece.
- Desde 23/08/2025, a transferência internacional com base em cláusulas contratuais segue o modelo da ANPD (Resolução CD/ANPD nº 19/2024). Usar o Convex Cloud exigiria um aditivo com essas cláusulas ou outra base do art. 33 da LGPD. Não verificamos se a Convex aceita esse aditivo.
- Segurança: SOC 2 Type 2, AES-256 em repouso, TLS em trânsito. Não há ISO 27001.

### As regras atuais continuam valendo?

| Regra (`docs/privacidade.md`) | No Convex |
| --- | --- |
| k-anonimato do ao vivo (`LIVE_TRAFFIC_MIN_USERS`, quem consulta fica fora) | Vale. `aggregateLive` é TypeScript puro em `packages/core` e roda numa query. |
| Retenção de `GPS_RETENTION_HOURS` | A rotina roda num cron. A versão apagada, porém, fica no log de documentos do Convex por um tempo. No Cloud, esse prazo não é publicado. No self-host, o `docker-compose.yml` do Convex define `DOCUMENT_RETENTION_DELAY` como 2 dias. Os backups guardados pelo Convex ficam 7 dias (manuais e diários) ou 14 dias (semanais, no plano Professional). Um backup baixado fica fora desse prazo. O prazo de hoje (`GPS_RETENTION_HOURS` depois do fim ou do abandono da viagem, na rodada de limpeza seguinte) passaria a valer só para as tabelas. No Cloud, o prazo do log de documentos é desconhecido. |
| `DELETE /me` numa transação, com `deleted_users` | Precisa de exclusão paginada (ver acima). As cópias em backup e no log de documentos ficam pelo mesmo prazo da linha anterior. |
| `GET /me/export` completo | Precisa de paginação, sem retrato consistente. |
| Hash do token, sem PII | Vale com JWT próprio assinado pelo servidor. Com o `Anonymous` do Convex Auth v1, as sessões passam a ser do Convex Auth, e a lista de aparelhos e a revogação teriam de ser refeitas. |

## Encaixe técnico

- Consultas por trecho: `seg` é uma string, e cada trecho vira uma busca por igualdade num índice. Funciona, dentro do limite de 4.096 intervalos por função.
- Consultas geoespaciais: só o componente beta (caixa e vizinhos, testado até cerca de 1 milhão de pontos) ou um geohash próprio.
- Volume de amostras: até 3.600 documentos por hora de navegação por usuário. Cada lote é uma mutation, o que cabe nos limites. O custo aparece no I/O (próxima seção).
- Agregação do ao vivo: o componente `aggregate` faz contagem e soma, mas não média ponderada com decaimento. A agregação continuaria em `packages/core`, lida por query. A reatividade só ajuda se o app assinar os trechos da rota.
- Testes: `convex-test` é um mock em JavaScript, sem cron e sem os limites de tamanho e tempo. Testar contra o backend local é possível, mas o guia o chama de "more involved" e diz que o tempo não pode ser controlado. Os 187 testes da API teriam de ser reescritos.
- Uso offline: o cliente React refaz as mutations até o servidor confirmar e reconecta sozinho. A documentação não diz que a fila sobrevive a reiniciar o app nem que o cache de consultas persiste. O app já faz mais que isso. `persistTrip` grava no aparelho o lote ainda não confirmado, e `resumeNavigation` o restaura e reenvia ao reabrir o app (`apps/mobile/src/lib/navigation.ts`). Com o Convex, essa persistência própria continuaria necessária. Não há ganho.

## Custo

Preços de 2026-12-03 (região dos EUA; fora dela, 1,3 vez):

| Plano | Preço | Chamadas de função | I/O do banco | Armazenamento | Conexões simultâneas |
| --- | --- | --- | --- | --- | --- |
| Free | US$ 0, com teto rígido | 1 milhão/mês | 1 GB/mês | 0,5 GB | 1.000 |
| Starter | paga o excedente: US$ 2,20 por milhão de chamadas, US$ 0,22/GB de I/O | 1 milhão incluído | 1 GB incluído | 0,5 GB incluído | 1.000 |
| Professional | US$ 25 por desenvolvedor/mês | 25 milhões, depois US$ 2 por milhão | 50 GB, depois US$ 0,20/GB | 50 GB | 10.000 |

No Free, ao bater o teto, "new mutations that attempt to commit more insertions or updates may fail". Log streams e exportação contínua só existem do Professional para cima.

Estimativa de volume, com hipóteses nossas, sem medição: 2 viagens de 30 min por dia útil, 22 dias por mês (22 horas de navegação por usuário ativo), e documento de amostra com cerca de 150 bytes mais o índice.

| Item | Por usuário ativo/mês | O que isso dá |
| --- | --- | --- |
| Chamadas (240 lotes por hora, mais plano, início, fim e alertas) | cerca de 6.000 | Free: cerca de 160 usuários. Professional: cerca de 4.000. |
| I/O de escrita das amostras (79.200 documentos) | cerca de 16 MB | Free: cerca de 60 usuários. |
| I/O de leitura das amostras no ao vivo, só com opt-in. A janela começa vazia e chega a 1.200 amostras aos 20 min, então numa viagem de 30 min cada lote relê em média 800 amostras, cerca de 120 KB | cerca de 0,63 GB | Free: menos de 2 usuários com opt-in esgotam o mês. Professional: cerca de 80 usuários com opt-in; com 1.000, cerca de US$ 115/mês. |
| I/O de leitura do plano no ao vivo (cada lote lê o documento inteiro do plano, com a geometria das rotas) | não medido | Cada 100 KB de plano somam cerca de 0,5 GB/mês por usuário com opt-in. |

O documento do Convex sobre tempo real diz que leituras em cache não pagam I/O, mas mutations não usam esse cache. A releitura do ao vivo poderia ser reescrita de forma incremental. Hoje isso não é problema, porque o SQLite local não cobra por leitura.

## Esforço e riscos da migração

- Reescrever `db.ts` (16 tabelas, 582 linhas) como schema e funções do Convex, e as 25 rotas de `app.ts` como funções do cliente ou HTTP actions. As HTTP actions só têm rota exata ou por prefixo, sem parâmetro de caminho.
- Trocar o token de aparelho por JWT próprio com chave assimétrica e JWKS, ou adotar o `Anonymous` do Convex Auth v1 e migrar as identidades e a revogação de aparelhos.
- Trocar `apps/mobile/src/lib/api.ts` (383 linhas) pelo cliente do Convex e mudar a URL configurável em Ajustes.
- Reescrever o self-host, `docs/privacidade.md` e os testes.
- Migrar os dados do SQLite com `npx convex import`.

Por estimativa, é uma reescrita da API inteira. Os riscos: dependência de um fornecedor com termos sem LGPD; componente geoespacial em beta; cobrança por I/O que cresce com o opt-in; e mudança de promessa pública de privacidade.

### Alternativas parciais

1. Convex só para a parte reativa (alertas e ao vivo). Os dados ficariam em dois bancos, `USER_TABLES` deixaria de cobrir tudo, a exclusão deixaria de ser atômica e o self-host teria dois backends. Não compensa.
2. Reatividade no próprio Fastify, com Server-Sent Events ou WebSocket para alertas e "Trânsito agora". Dá o ganho visível do Convex sem trocar banco, auth nem self-host. Só vale se o polling de 60 s virar queixa.
3. Se um dia o SQLite num processo não aguentar, o caminho natural é Postgres com PostGIS, que resolve geoespacial e escala sem mudar o modelo de privacidade.

## Recomendação

Não adotar. Prioridade sugerida: Low.

O ganho real é atualizar alertas sem polling, e a alternativa 2 entrega isso com uma fração do trabalho. Reavaliar se uma destas condições mudar:

- o Convex abrir região no Brasil e incluir a LGPD no DPA;
- o app passar a precisar de sincronização entre aparelhos ou de colaboração em tempo real;
- o projeto desistir do self-host como forma de uso suportada.

## Fontes

Consultadas em 2026-12-03.

- Preços: https://www.convex.dev/pricing e https://www.convex.dev/pricing/faq
- Limites: https://docs.convex.dev/production/state/limits
- Regiões: https://docs.convex.dev/production/regions
- Self-host: https://docs.convex.dev/self-hosting, https://github.com/get-convex/convex-backend/blob/main/self-hosted/README.md, `self-hosted/docker/docker-compose.yml` e `self-hosted/advanced/` no mesmo repositório
- Licença: https://github.com/get-convex/convex-backend/blob/main/LICENSE.md
- DPA: https://www.convex.dev/legal/dpa
- Termos: https://www.convex.dev/legal/tos (vigentes desde 27/02/2026)
- Política de privacidade: https://www.convex.dev/legal/privacy (atualizada em 24/09/2024)
- Subprocessadores: https://www.convex.dev/legal/subprocessors
- Segurança: https://www.convex.dev/security
- Backups: https://docs.convex.dev/database/backup-restore
- Índices: https://docs.convex.dev/database/reading-data/indexes/
- Runtimes e actions: https://docs.convex.dev/functions/runtimes e https://docs.convex.dev/functions/actions
- HTTP actions: https://docs.convex.dev/functions/http-actions
- Tempo real e cache: https://docs.convex.dev/realtime
- OCC: https://docs.convex.dev/database/advanced/occ
- Cron e agendamento: https://docs.convex.dev/scheduling/cron-jobs e https://docs.convex.dev/scheduling/scheduled-functions
- Auth e JWT próprio: https://docs.convex.dev/auth, https://docs.convex.dev/auth/convex-auth e https://docs.convex.dev/auth/advanced/custom-jwt
- Provedor anônimo (Convex Auth v1): https://labs.convex.dev/auth/api_reference/providers/Anonymous e https://labs.convex.dev/auth/config/anonymous
- Cliente React e React Native: https://docs.convex.dev/client/react e https://docs.convex.dev/client/react-native
- Testes: https://docs.convex.dev/testing/convex-test e https://docs.convex.dev/testing/convex-backend
- Componente geoespacial: https://www.convex.dev/components/geospatial e https://github.com/get-convex/geospatial
- Componente de agregação: https://www.convex.dev/components/aggregate
- Transferência internacional (ANPD): https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/international-affairs
