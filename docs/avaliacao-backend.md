# Avaliação de backend: Convex e alternativas

Avaliação pedida na #231. A primeira versão (#232, 2026-12-03) avaliava trocar o backend inteiro pelo Convex. Esta versão segue o escopo decidido em 2026-12-06: o Convex entra só como opção da nuvem, ao lado de uma camada de armazenamento trocável, com prova de conceito, comparação de alternativas e projeção de custo.

Fontes primárias consultadas em 2026-12-06 (lista no fim). Onde um número é estimativa ou hipótese, o texto diz. Nada mudou no caminho de produção. O código da prova de conceito está em `experiments/convex-alerts/`.

## Resumo

Recomendação: não adotar o Convex, nem como opção da nuvem. Prioridade sugerida para o Convex: Low.

O motivo mudou em relação à primeira versão. Com self-host gratuito e o mesmo código, o Fastify continua sendo a API do app em qualquer instalação. O Convex passaria a ser só o banco atrás dele. Nesse papel, ele perde o que tem de melhor, que é o app assinar consultas sem código de servidor, e mantém os custos:

- Cada operação no banco ficou 10 a 18 vezes mais lenta nas duas rodadas da medição local (p50 de 13,0 ms contra 0,8 ms numa gravação de alerta, na rodada 2).
- A cobrança por I/O cresce com o opt-in do trânsito ao vivo. Com 10.000 usuários ativos, a conta vai de US$ 239 a US$ 875 por mês, contra cerca de US$ 23 no Railway com SQLite.
- Os limites de transação continuam quebrando a exclusão e a exportação atômicas de `docs/privacidade.md`.
- Não há região no Brasil.

O que vale fazer, em ordem:

1. Medium: atualização de alertas por Server-Sent Events no Fastify. Dá o ganho visível do Convex (42 a 64 ms de entrega medidos no Convex contra 30 s de atraso médio com o polling de 60 s) em qualquer backend.
2. Medium: extrair a camada de armazenamento (contrato assíncrono por operação de domínio, com o SQLite como implementação de referência e testes de contrato). É pré-requisito de qualquer segundo backend.
3. Low, com gatilho: adaptador Postgres quando a nuvem paga se aproximar do teto de um processo Node (estimado em torno de 10.000 usuários ativos, a confirmar com medição) ou quando a nuvem precisar de dados no Brasil.
4. Low, com gatilho: PowerSync sobre o Postgres, só se o app passar a exigir uso offline além do que já faz.

## Premissas

- O Wayboo é AGPL-3.0. A cobrança vale só pelo que roda na nuvem. O self-host é gratuito, com o mesmo código, menos o que for exclusivo da nuvem.
- No self-host, quem hospeda escolhe o banco e responde pelos recursos que mantém ou perde e pela LGPD, como controlador dos dados.
- Na nuvem paga, o projeto é o controlador e responde pela LGPD, inclusive pela transferência internacional se os dados saírem do Brasil.
- Os custos de Valhalla, Photon e tiles ficam fora da comparação, porque são iguais em todos os cenários. A #244 trata deles.

## Como o backend funciona hoje

- API Fastify com SQLite embutido (`node:sqlite`, WAL) em `apps/api/src/db.ts`: 618 linhas, 20 tabelas, um processo, um arquivo no volume. `apps/api/src` tem 5.081 linhas e `apps/api/test` tem 4.108 linhas, com 243 testes.
- Todo acesso ao banco é síncrono. `db.ts` tem 49 chamadas a `db.prepare` ou `db.exec`. Outros 46 pontos usam `db` ou `transaction()` direto: `admin/store.ts` (19), `services/trips.ts` (13), `app.ts` (7, nos alertas), `admin/settings.ts` (3), `scripts/simulate-commutes.ts` (2), `admin/routes.ts` (1) e `services/assistant.ts` (1).
- O app grava GPS a 1 Hz e envia um lote a cada 15 s (`FLUSH_EVERY_MS` em `apps/mobile/src/lib/navigation.ts:59`). Com o opt-in coletivo, cada lote relê até 20 min de amostras da viagem e grava em `live_obs` (`recordLiveTraffic` em `apps/api/src/services/trips.ts`).
- Alertas usam caixa de latitude e longitude (`alertsInBox`, índice `alerts_geo`). O app consulta a cada 60 s (`apps/mobile/src/app/index.tsx:177`).
- Retenção, exportação e exclusão percorrem a mesma lista `USER_TABLES`. A exclusão roda numa transação (`deleteUserData`).
- A API de teste no Railway usou em média 106 MB de RAM nos últimos 7 dias, com pico de 253 MB, e 60 MB de disco (métricas do serviço `api`, consultadas em 2026-12-06).

## Camada de armazenamento trocável

### Contrato

O contrato fica no nível das operações de domínio, não de SQL nem de transação genérica. Cada operação é atômica por conta do backend. Isso é obrigatório para o Convex, onde a transação só existe dentro de uma mutation no servidor, e também simplifica Postgres e Turso, que pagam latência de rede a cada ida.

Todas as operações devolvem `Promise`. Hoje o código é síncrono, e essa conversão é a maior parte do trabalho, porque cada chamador passa a usar `await`.

```ts
// apps/api/src/store/types.ts (proposta)
export interface Store {
  devices: {
    register(token: string, legacyUserId?: string): Promise<{ userId: string } | null>;
    ofToken(token: string, now: number): Promise<{ userId: string; deviceId: string } | null>;
    list(userId: string): Promise<DeviceRecord[]>;
    revoke(userId: string, deviceId: string, now: number): Promise<'revoked' | 'not_found' | 'last'>;
  };
  learning: {
    loadStats(userId: string, segs: string[]): Promise<StatsMap>;
    statsByPrefix(userId: string, prefix: string, minW: number): Promise<{ key: string; stat: DecayedStat }[]>;
    prefs(userId: string): Promise<{ weights: PreferenceWeights; updates: number }>;
    places(userId: string): Promise<Place[]>;
    routines(userId: string): Promise<(Routine & { trips: number })[]>;
    routineRoutes(userId: string, originId: string, destId: string): Promise<RoutineRoutes | null>;
    saveRoutineRoutes(userId: string, originId: string, destId: string, v: RoutineRoutes): Promise<void>;
  };
  plans: {
    save(userId: string, plan: PlanResponse): Promise<boolean>; // falso se o usuário foi apagado
    get(userId: string, planId: string): Promise<PlanResponse | null>;
  };
  trips: {
    start(input: TripStart): Promise<void>;
    appendBatch(input: SampleBatch): Promise<BatchResult>; // amostras, perna nova e ao vivo numa operação
    finish(input: TripFinish): Promise<TripSummary>; // estatísticas, anomalias, lugares e status juntos
    discard(userId: string, tripId: string, now: number): Promise<void>;
    get(userId: string, tripId: string): Promise<TripRecord | null>;
  };
  live: {
    load(segs: string[], now: number, windowMs: number): Promise<LiveObservation[]>;
  };
  alerts: {
    inBox(box: Box, now: number, viewer?: string): Promise<RoadAlert[]>;
    byId(id: string, viewer: string): Promise<RoadAlert | null>;
    reportOrConfirm(userId: string, input: AlertCreate, now: number): Promise<RoadAlert>;
    vote(userId: string, alertId: string, up: boolean, now: number): Promise<'ok' | 'own' | 'repeated' | 'not_found'>;
  };
  privacy: {
    shareCrowd(userId: string): Promise<boolean>;
    setShareCrowd(userId: string, share: boolean): Promise<void>;
    exportUser(userId: string): Promise<UserDataExport>;
    deleteUser(userId: string): Promise<Record<string, number>>;
    purgeExpired(retentionMs: number, now: number, liveWindowMs: number): Promise<PurgeResult>;
  };
  admin: { /* developers, activation code, server_settings e admin_log, como em admin/store.ts e admin/settings.ts */ };
  capabilities: StoreCapabilities;
  /** Opcional. Sem ele, o Fastify avisa os assinantes depois das próprias escritas, o que basta com um processo. */
  watch?: { alerts(box: Box, onChange: () => void): () => void };
}

export interface StoreCapabilities {
  atomicUserDelete: boolean; // DELETE /me numa transação
  consistentExport: boolean; // GET /me/export num retrato só
  exactRetention: boolean; // nenhuma cópia do rastro além de GPS_RETENTION_HOURS fora de backups
  multiProcess: boolean; // mais de uma réplica da API no mesmo banco
}
```

Regras do contrato:

- O Fastify continua sendo a única API do app, com o mesmo token de aparelho, em qualquer backend. O app não muda.
- A atualização em tempo real chega ao app por SSE do Fastify. Com SQLite e um processo, o próprio Fastify sabe quando grava um alerta. Com várias réplicas, o backend precisa de `watch` (Postgres com `LISTEN/NOTIFY`, Convex com assinatura).
- `capabilities` sai em `GET /health` e no guia do self-host. Quem hospeda vê o que perde antes de escolher. `docs/privacidade.md` passa a dizer quais garantias dependem do backend.
- Um conjunto de testes de contrato roda contra cada backend. Os 243 testes atuais continuam contra o SQLite.
- A escolha é por variável de ambiente (`STORE=sqlite|postgres|...`). O padrão continua SQLite.

### O que cada backend precisa implementar e o que perde

| Backend | Implementa | Perde em relação ao SQLite | Ganha | Esforço estimado |
| --- | --- | --- | --- | --- |
| SQLite (`node:sqlite`) | O contrato, com o SQL de hoje movido de `app.ts`, `admin/` e `services/` para o adaptador | Nada. É a referência. | Nada. Continua com um processo só. | 3 a 5 dias para a conversão assíncrona, mais 1 a 2 dias para os testes de contrato |
| Postgres (com PostGIS opcional) | O mesmo SQL com poucas mudanças de dialeto (`ON CONFLICT` já é igual), pool de conexões, transação por operação, `LISTEN/NOTIFY` para `watch` | Um contêiner a mais no self-host | Várias réplicas da API, índice geoespacial, backup e réplicas gerenciados em qualquer provedor | 3 a 5 dias |
| Turso / libSQL | O SQL de hoje pelo cliente remoto assíncrono | Extensões carregáveis não são suportadas; não há R*Tree na lista de extensões. A caixa de alertas continua com índice em `lat, lon`, como hoje. Cada operação paga a ida pela rede. | Banco gerenciado com várias réplicas da API e réplica local de leitura | 1 a 2 dias depois do passo do SQLite |
| Convex | Schema e uma mutation ou query por operação, chamadas pelo Fastify com `ConvexHttpClient`; deploy das funções com a CLI do Convex | `atomicUserDelete` (limite de 16.000 escritas por mutation), `consistentExport` (32.000 documentos ou 16 MiB por query), `exactRetention` (log de documentos de 2 dias no self-host e prazo não publicado no Cloud), índice com um intervalo só | `watch` nativo | 8 a 12 dias, mais reescrever `docs/privacidade.md` |

As estimativas vêm da contagem de pontos de acesso acima e da prova de conceito, não de trabalho já feito.

## Prova de conceito: alertas no Convex

O fluxo de alertas (`GET /alerts`, `POST /alerts` e `POST /alerts/:id/vote`) foi portado para o Convex em `experiments/convex-alerts/`, fora dos workspaces e sem tocar em `apps/`. O backend do Convex rodou localmente com Docker, sem conta e sem cobrança. O README do diretório explica como repetir.

### Ambiente

- MacBook com OrbStack (Docker 29.8.2, VM com 8 CPUs e 7,8 GiB).
- Convex: imagem `ghcr.io/convex/convex-backend:latest` de 2026-11-30, SQLite no volume, `DISABLE_BEACON=true`, cliente `convex` 1.51.1.
- Fastify: a API atual (`apps/api/src/server.ts`) com banco novo, rodando direto no macOS.
- Os dois atendem em `127.0.0.1`. O encaminhamento de porta da VM pesa pouco: `GET /version` do Convex teve p50 de 0,38 ms contra 0,32 ms do `GET /health` do Fastify.
- Carga: 2.000 alertas espalhados pela cidade de São Paulo antes da medição, depois 300 gravações e 300 leituras de uma janela de cerca de 10 km (em média 125 alertas por resposta). Requisições em série, um cliente.
- Duas rodadas, cada uma com contêiner, volume e banco novos. A rodada 1 rodou com `docker stats` amostrando a cada 2 s em paralelo. A rodada 2 rodou sem essa amostragem, depois das correções do review no script (prazo de 5 s por entrega, descarte de rodadas em que o `report` confirma um alerta já existente e checagem de status HTTP). Na rodada 2, nenhuma entrega estourou o prazo e nenhuma rodada foi descartada. Não há registro equivalente da rodada 1, então as rodadas ficam separadas. A hipótese para a diferença é a variação da máquina e a amostragem do `docker stats`, mas ela não foi verificada.
- Rodada 3, só do Convex, em 2026-12-07. Mede a entrega pelo instante em que o assinante recebe o id, não pela resposta da mutation, e o prazo de 5 s cobre a mutation. Nas rodadas 1 e 2, quando a entrega chegava antes da resposta da mutation, a latência contava até a resposta, o que pode ter aumentado esses valores.

### Latência

p50 / p95 / p99, rodadas 1, 2 e 3 (a 3 só no Convex):

| Operação | Convex | Fastify + SQLite |
| --- | --- | --- |
| Reportar alerta | 13,7 / 22,8 / 35,0 ms; 13,0 / 19,0 / 29,0 ms; 12,7 / 24,7 / 35,0 ms | 1,4 / 3,5 / 7,3 ms e 0,8 / 4,2 / 7,1 ms |
| Alertas da janela, com `mine` e `myVote` | 37,7 / 68,3 / 141,4 ms; 22,6 / 29,1 / 49,2 ms; 24,7 / 30,8 / 41,9 ms | 2,2 / 4,8 / 9,3 ms e 1,3 / 1,6 / 2,0 ms |
| Alertas da janela, sem quem pergunta | 17,4 / 24,7 ms (p50 / p95, só na rodada 1) | não medido |
| Alerta novo até a tela de outro usuário | 64,0 / 88,5 / 122,2 ms; 43,8 / 72,8 / 108,2 ms; 42,2 / 60,5 / 72,4 ms (assinatura) | 30 s em média, até 60 s (polling atual) |

A leitura no Convex custa mais por dois motivos que a prova de conceito deixou visíveis. O índice aceita um intervalo só, então a consulta lê a faixa de latitude inteira e filtra a longitude depois. E o voto de quem pergunta vira uma busca por alerta, onde o SQLite faz um `LEFT JOIN`. Um campo de geohash reduziria a primeira parte. A segunda é do modelo de documentos.

### Recursos

| Item | Convex self-hosted | Fastify + SQLite |
| --- | --- | --- |
| Imagem | 588 MB | 414 MB (`wayboo-api`, build local) |
| RAM ociosa ao subir | 14,6 MiB | 76 MB de RSS local (com `tsx`); 106 MB em média no Railway |
| RAM durante e depois da carga | 138 MiB de pico e 157 MiB ao fim na rodada 1; 138 MiB ao fim na rodada 2 | 253 MB de pico no Railway em 7 dias, com outro perfil de uso |
| Disco com cerca de 2.650 alertas e votos | 3,0 MB no volume | 4,7 MB (`bench.db` mais WAL ainda não consolidado) |
| Passo de deploy | `npx convex deploy` com URL e admin key: 5,6 s | nenhum além da imagem |

O Convex não publica requisitos de hardware (README do self-host e página de self-hosting). Os números acima valem para esta carga pequena.

### Linhas de código e esforço

- Convex: 118 linhas sem comentários (17 no schema e 101 nas funções).
- Fastify: cerca de 100 linhas para o mesmo fluxo em `app.ts` e `db.ts`.
- A prova de conceito não tem auth (`userId` vai como argumento), rate limit, retenção, exportação nem exclusão. Com isso, o porte real seria maior.
- Escrever, publicar e medir levou cerca de uma hora de trabalho de agente. Ajudou que o fluxo seja pequeno e já isolado.

## Comparação das alternativas

| Critério | Convex | Supabase | PocketBase | ElectricSQL | PowerSync | Turso |
| --- | --- | --- | --- | --- | --- | --- |
| Reatividade | Assinatura de query, medida em 42 a 64 ms (p50) | Realtime: Postgres Changes, Broadcast e Presence; a doc indica Broadcast acima de cerca de 3.000 assinantes na mesma mudança | SSE por coleção ou registro | Sincroniza leituras ("shapes"); não sincroniza escritas | Sincroniza para um SQLite no aparelho | CDC no README do Turso; sem assinatura por push documentada |
| Geoespacial | Índice com um intervalo; componente geoespacial em beta ou geohash próprio | PostGIS | Campo `geoPoint` e filtro `geoDistance`; índice espacial não informado | O que o Postgres tiver (sem limites de extensão, diz a doc) | PostGIS chega ao app como texto (WKB em hex); funções ST no servidor | Sem R*Tree nem extensões carregáveis; caixa por índice em `lat, lon` |
| Offline do app | A doc de React Native não fala em offline | Sem cliente offline oficial | Não informado | PGlite ainda não roda em React Native; persistência no Expo não informada | SDK React Native e Expo com escrita local e fila de envio | Sync com escrita local, mas sem SDK oficial para React Native (só OP-SQLite, da comunidade) |
| Self-host | Um contêiner de 588 MB, FSL que vira Apache-2.0 em dois anos | Cerca de 11 serviços, mínimo de 4 GB de RAM, 2 núcleos e 40 GB de SSD | Um binário com SQLite, MIT; pré-1.0, "NOT recommended for production critical applications"; repositório do GitHub arquivado em 2026-10-26 e movido para outro endereço | Imagem `electricsql/electric`, Apache-2.0, Postgres 14+ com replicação lógica | Imagem `journeyapps/powersync-service` (Open Edition, Apache-2.0), sem dashboard | libSQL server, MIT |
| Dados no Brasil (nuvem) | Não há região | `sa-east-1` (São Paulo) | Não há nuvem oficial | Não verificado | Região `br` (`sa-east-1`) | Lista de regiões de exemplo sem o Brasil |
| LGPD no DPA | Não cita | Não cita | Não se aplica | Não verificado | Não cita no trecho lido | Cita leis de proteção de dados brasileiras |
| Custo de entrada da nuvem | Professional: US$ 25 por desenvolvedor/mês | Pro: US$ 25/mês, com US$ 10 de crédito de computação | Só a máquina | PAYG: US$ 1 por milhão de escritas, leituras grátis | Pro: a partir de US$ 49/mês | Developer: US$ 4,99/mês; Scaler: US$ 24,92/mês |
| Esforço no Wayboo | Adaptador Convex (8 a 12 dias) | Adaptador Postgres (3 a 5 dias); o Realtime é opcional | Substitui o Fastify em vez de ser um banco atrás dele; não cabe na camada | Adaptador Postgres e mudanças no app | Adaptador Postgres, banco local no app e regras de sync | Adaptador libSQL (1 a 2 dias) |

Notas:

- Supabase, ElectricSQL e PowerSync dependem de Postgres. O mesmo adaptador Postgres serve aos três e ao Postgres próprio do self-host.
- Três empresas mudaram de dono ou de rumo neste ano, segundo os próprios sites: "Turso is joining Supabase" (página de preços), "Electric is joining Neon at Databricks" (post de 2026-08-11) e o repositório do PocketBase arquivado. Isso pesa contra depender de recursos exclusivos de qualquer um deles.
- O uso offline que o Wayboo precisa hoje é guardar o lote ainda não confirmado durante a navegação. O app já faz isso (`persistTrip` e `resumeNavigation` em `apps/mobile/src/lib/navigation.ts`). Só o PowerSync acrescentaria algo, e só se o app passar a ler e gravar dados sem rede de forma geral.

## Custo: Convex Cloud contra Railway

### Volumes e hipóteses

Três volumes de usuários ativos por mês, ou seja, usuários que navegam: 1.000, 10.000 e 50.000. As hipóteses por usuário ativo, sem medição, são as mesmas da primeira versão:

- 2 viagens de 30 min por dia útil, 22 dias: 22 h de navegação, 5.280 lotes e cerca de 6.000 chamadas por mês.
- 30% com opt-in no trânsito ao vivo.
- I/O de banco: 20 MB de escrita (amostras e estatísticas) e 20 MB de leitura (planos e alertas). Com opt-in, mais 1,13 GB se o porte reler as amostras e o plano a cada lote, como o código faz hoje (0,63 GB de amostras e 0,5 GB de um plano de 100 KB), ou 0,07 GB se a leitura for reescrita de forma incremental.
- 5 MB armazenados por usuário (estatísticas e lugares; o rastro sai em 24 h) e 15 MB de tráfego de saída por mês.
- Custo de CPU de um lote: 5 ms. É a hipótese mais frágil, porque não foi medida (ver Pendências do PR).
- Pico: toda a navegação concentrada em 4 h por dia útil.
- Convex com um desenvolvedor no Professional. Railway no Pro, que custa US$ 20 por mês e inclui US$ 20 de uso.

### Preços usados

| Item | Convex Professional | Railway Pro |
| --- | --- | --- |
| Base | US$ 25 por desenvolvedor/mês | US$ 20/mês por workspace, com US$ 20 de uso incluído |
| Chamadas | 25 milhões incluídos, depois US$ 2 por milhão | não se aplica |
| I/O do banco | 50 GB incluídos, depois US$ 0,20/GB | não se aplica |
| Armazenamento | 50 GB incluídos, depois US$ 0,20/GB | volume a US$ 0,15/GB/mês |
| Saída | 50 GB incluídos, depois US$ 0,12/GB | US$ 0,05/GB |
| Computação | queries e mutations grátis; actions a US$ 0,30/GB-hora acima de 250 | RAM a US$ 10/GB/mês, CPU a US$ 20/vCPU/mês |

### A conta

Convex Cloud, por mês. No desenho da camada de armazenamento, o Fastify continua na frente, então o cenário soma um Fastify sem estado no Railway. A análise do lote continua no Fastify, então ele precisa das mesmas réplicas do cenário do Railway.

| Usuários ativos | Chamadas | I/O (como hoje / incremental) | Convex (como hoje / incremental) | Fastify no Railway | Total (como hoje / incremental) |
| --- | --- | --- | --- | --- | --- |
| 1.000 | 6 milhões | 379 GB / 61 GB | US$ 91 / US$ 27 | US$ 20 | US$ 111 / US$ 47 |
| 10.000 | 60 milhões | 3.790 GB / 610 GB | US$ 855 / US$ 219 | US$ 20 | US$ 875 / US$ 239 |
| 50.000 | 300 milhões | 18.950 GB / 3.050 GB | US$ 4.479 / US$ 1.299 | US$ 65 | US$ 4.544 / US$ 1.364 |

Exemplo da linha de 10.000, no cenário incremental: US$ 25 de base, mais 35 milhões de chamadas excedentes a US$ 2 (US$ 70), mais 560 GB de I/O excedente a US$ 0,20 (US$ 112), mais 100 GB de saída excedente a US$ 0,12 (US$ 12), igual a US$ 219.

Railway com Fastify e SQLite, por mês:

| Usuários ativos | Lotes por segundo (média / pico) | CPU no pico, com 5 ms por lote | Recursos | Uso | Total |
| --- | --- | --- | --- | --- | --- |
| 1.000 | 2 / 17 | 0,08 vCPU | 0,25 GB de RAM, 0,03 vCPU em média, 5 GB de volume, 15 GB de saída | US$ 4,60 | US$ 20 |
| 10.000 | 20 / 167 | 0,83 vCPU | 0,5 GB, 0,15 vCPU, 50 GB, 150 GB | US$ 23 | US$ 23 |
| 50.000 | 102 / 833 | 4,2 vCPU | não cabe num processo; com Postgres: seis réplicas da API (até 0,7 vCPU cada no pico; 1,5 GB e 0,5 vCPU em média no total) e Postgres (2 GB, 0,3 vCPU, 250 GB) | US$ 126 | US$ 126 |

Leitura dos números:

- O Railway cobra o uso medido, não o reservado. Por isso o pico de 4,2 vCPU pesa na quantidade de réplicas (cada uma é uma thread de Node, com teto de 1 vCPU), e a conta usa a CPU média mais a RAM de base de cada réplica.
- O Node roda o SQLite síncrono numa thread só. Com 5 ms por lote, um processo satura perto de 200 lotes por segundo, ou cerca de 3.000 pessoas navegando ao mesmo tempo. O volume de 10.000 fica a 83% disso no pico. Esse é o gatilho real do adaptador Postgres, e depende da medição do custo do lote.
- Mesmo com a leitura do ao vivo reescrita, o Convex sai 2 a 11 vezes mais caro que o Railway nesses volumes. A maior parte vem das chamadas (6.000 por usuário) e do I/O.
- Nos dois cenários, os dados ficam fora do Brasil. O Railway também não tem região na América do Sul, e o DPA dele também não cita a LGPD.

## Privacidade e LGPD

- Self-host: quem hospeda é o controlador. A camada de armazenamento só precisa deixar claro, por `capabilities` e no guia, quais garantias de `docs/privacidade.md` cada backend mantém.
- Nuvem paga: o projeto é o controlador. Hoje, nem o Railway nem o Convex têm região no Brasil ou citam a LGPD no DPA. Os dois exigiriam as cláusulas-padrão da ANPD (Resolução CD/ANPD nº 19/2024) ou outra base do art. 33. Supabase e PowerSync têm região em São Paulo. Turso cita leis brasileiras no DPA, mas não lista região no Brasil.
- A retenção exata de `GPS_RETENTION_HOURS` só vale onde o backend não guarda versões antigas. O Convex guarda por `DOCUMENT_RETENTION_DELAY` (padrão de 2 dias no self-host, prazo não publicado no Cloud). No Postgres, o `VACUUM` remove as tuplas mortas, mas o WAL e os backups do provedor seguem as regras dele.

## O que continua valendo da primeira versão

Os pontos abaixo vêm da primeira versão, com fontes de 2026-12-03, e não foram consultados de novo:

- Runtime de queries e mutations sem `fetch`, com `Date.now()` congelado. Planejamento e chamadas a Valhalla, Open-Meteo e IA viram actions, sem transação única.
- Limites por transação: 32.000 documentos lidos, 16.000 escritos, 4.096 intervalos de índice, 1 s de código do usuário.
- Auth: o provedor `Anonymous` só existe no Convex Auth v1, que recebe apenas correções de segurança. No desenho com o Fastify na frente, o token de aparelho continua e o problema some.
- `convex-test` não roda cron nem os limites. Os testes do adaptador Convex precisariam do backend local.
- A tabela de preços de 2026-12-06 lista também computação de actions e saída de dados, que a primeira versão não considerou. As contas acima usam os preços de 2026-12-06.

## Recomendação

Não adotar o Convex, nem como opção da nuvem. Prioridade: Low.

Sob o modelo de negócio, o Fastify fica em todas as instalações. O Convex então vira um banco remoto com deploy próprio, operações 10 vezes mais lentas, cobrança por I/O e garantias de privacidade mais fracas. O ganho de tempo real se consegue com SSE no Fastify.

Ordem sugerida:

1. Medium: SSE para os alertas no Fastify, com aviso em processo depois das escritas.
2. Medium: camada de armazenamento com o contrato acima, o SQLite como adaptador de referência e testes de contrato. Fazer antes de qualquer segundo backend.
3. Low: medir o custo de CPU do lote de amostras para fixar o teto de um processo.
4. Low, com gatilho: adaptador Postgres, quando a nuvem chegar perto do teto ou precisar de dados no Brasil. Um Postgres gerenciado em São Paulo (o Supabase é uma opção) resolve as duas coisas e serve também ao self-host.
5. Low, com gatilho: PowerSync, se o app precisar de offline geral.

Reavaliar o Convex se ele abrir região no Brasil, citar a LGPD no DPA e o projeto aceitar que a nuvem tenha uma API diferente do self-host.

## Fontes

Consultadas em 2026-12-06, salvo indicação.

Convex:

- Preços: https://www.convex.dev/pricing e https://www.convex.dev/pricing/faq
- Regiões: https://docs.convex.dev/production/regions
- Self-host: https://docs.convex.dev/self-hosting, https://github.com/get-convex/convex-backend/blob/main/self-hosted/README.md e https://github.com/get-convex/convex-backend/blob/main/self-hosted/docker/docker-compose.yml
- React Native: https://docs.convex.dev/client/react-native
- Consultadas em 2026-12-03 e ainda válidas: limites (https://docs.convex.dev/production/state/limits), runtimes (https://docs.convex.dev/functions/runtimes), índices (https://docs.convex.dev/database/reading-data/indexes/), auth (https://docs.convex.dev/auth e https://labs.convex.dev/auth/config/anonymous), testes (https://docs.convex.dev/testing/convex-test), componente geoespacial (https://github.com/get-convex/geospatial), DPA (https://www.convex.dev/legal/dpa), licença (https://github.com/get-convex/convex-backend/blob/main/LICENSE.md)

Railway:

- Preços e planos: https://railway.com/pricing e https://docs.railway.com/reference/pricing/plans
- Regiões: https://docs.railway.com/reference/regions
- DPA: https://railway.com/legal/dpa
- Métricas da API de teste: serviço `api` do projeto `wayboo`, últimos 7 dias, pelo MCP do Railway

Supabase:

- Preços: https://supabase.com/pricing e https://supabase.com/docs/guides/platform/compute-add-ons
- Regiões: https://supabase.com/docs/guides/platform/regions
- Realtime: https://supabase.com/docs/guides/realtime, https://supabase.com/docs/guides/realtime/postgres-changes e https://supabase.com/docs/guides/realtime/limits
- PostGIS: https://supabase.com/docs/guides/database/extensions/postgis
- Self-host: https://supabase.com/docs/guides/self-hosting/docker
- DPA: https://supabase.com/legal/dpa

PocketBase:

- https://pocketbase.io/docs/, https://pocketbase.io/docs/api-realtime/, https://pocketbase.io/docs/collections/, https://pocketbase.io/docs/api-rules-and-filters/, https://pocketbase.io/faq/ e https://github.com/pocketbase/pocketbase

ElectricSQL (os endereços de electric-sql.com redirecionam para electric.ax):

- https://electric.ax/, https://electric.ax/docs/intro, https://electric.ax/docs/guides/writes, https://electric.ax/docs/guides/deployment, https://electric.ax/pricing e https://electric.ax/docs/sync/integrations/expo

PowerSync:

- https://www.powersync.com/, https://www.powersync.com/pricing, https://www.powersync.com/legal/licensing-terms, https://www.powersync.com/legal/dpa e https://www.powersync.com/legal/subprocessors
- https://docs.powersync.com/configuration/powersync-service/cloud-instances.md, https://docs.powersync.com/client-sdks/advanced/gis-data-postgis.md, https://docs.powersync.com/intro/self-hosting.md e https://docs.powersync.com/client-sdks/reference/react-native-and-expo.md

Turso:

- https://turso.tech/pricing, https://turso.tech/dpa, https://docs.turso.tech/, https://docs.turso.tech/sdk, https://docs.turso.tech/features/embedded-replicas, https://docs.turso.tech/sql-reference/extensions.md e https://docs.turso.tech/api-reference/locations/list.md
- https://github.com/tursodatabase/libsql e https://github.com/tursodatabase/turso

LGPD:

- Transferência internacional (ANPD): https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/international-affairs
