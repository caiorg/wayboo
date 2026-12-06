import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

// Mesmas colunas de `alerts` e `alert_votes` em `apps/api/src/db.ts`.
export default defineSchema({
  alerts: defineTable({
    type: v.string(),
    lat: v.number(),
    lon: v.number(),
    note: v.union(v.string(), v.null()),
    createdAt: v.number(),
    expiresAt: v.number(),
    up: v.number(),
    down: v.number(),
    reporter: v.string(),
  })
    // O índice aceita um intervalo só (lat). Longitude e validade viram filtro sobre o que o intervalo devolve.
    .index('by_lat', ['lat']),
  alertVotes: defineTable({ alertId: v.id('alerts'), userId: v.string(), up: v.boolean() }).index('by_alert_user', ['alertId', 'userId']),
});
