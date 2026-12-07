# Experimento: alertas no Convex self-hosted

Prova de conceito da #231. Não faz parte do produto: fica fora dos workspaces do Bun, não roda no CI e não é importado por `apps/`. Resultados e conclusões em `docs/avaliacao-backend.md`.

Porta `GET /alerts`, `POST /alerts` e `POST /alerts/:id/vote` de `apps/api/src/app.ts` para funções do Convex (`convex/alerts.ts`). Não tem auth: `userId` vai como argumento.

## Repetir a medição

Precisa de Docker e Node 24. Nada aqui pede conta no Convex.

```sh
cd experiments/convex-alerts
docker compose -p convex-poc up -d --wait
KEY=$(docker compose -p convex-poc exec backend ./generate_admin_key.sh | tail -1)
printf "CONVEX_SELF_HOSTED_URL='http://127.0.0.1:3210'\nCONVEX_SELF_HOSTED_ADMIN_KEY='%s'\n" "$KEY" > .env.local
npm install
npx convex deploy --yes

# Em outro terminal, a API atual com um banco descartável:
#   cd apps/api && DB_PATH=/tmp/bench.db PORT=8799 ../../node_modules/.bin/tsx src/server.ts

node bench.ts            # Convex e Fastify
node bench.ts convex     # só Convex
docker stats --no-stream convex-poc-backend-1

docker compose -p convex-poc down -v   # apaga o contêiner e o volume
```

`N`, `SEED` e `REACTIVE` mudam o número de requisições, de alertas pré-carregados e de rodadas da medição de assinatura.
