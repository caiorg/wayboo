import { ConvexError, v } from 'convex/values';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';

// Porte de `GET /alerts`, `POST /alerts` e `POST /alerts/:id/vote` (`apps/api/src/app.ts`).
// Sem auth: `userId` chega como argumento. Um porte real precisaria de JWT próprio (ver docs/avaliacao-backend.md).

const TTL_MIN: Record<string, number> = {
  accident: 45,
  traffic: 30,
  hazard: 60,
  pothole: 60 * 24 * 14,
  police: 60,
  speed_camera: 60 * 24 * 180,
  road_closed: 60 * 6,
  flood: 60 * 3,
};

async function toAlert(ctx: QueryCtx, a: Doc<'alerts'>, viewer?: string) {
  const base = {
    id: a._id,
    type: a.type,
    lat: a.lat,
    lon: a.lon,
    note: a.note,
    createdAt: new Date(a.createdAt).toISOString(),
    expiresAt: new Date(a.expiresAt).toISOString(),
    upvotes: a.up,
    downvotes: a.down,
  };
  if (viewer === undefined) return base;
  const vote = await ctx.db
    .query('alertVotes')
    .withIndex('by_alert_user', (q) => q.eq('alertId', a._id).eq('userId', viewer))
    .unique();
  return { ...base, mine: a.reporter === viewer, myVote: vote ? (vote.up ? 'up' : 'down') : null };
}

/**
 * `now` vem do cliente, arredondado. A query reativa só roda de novo quando há escrita; um alerta que expira
 * não escreve nada, então sem `now` como argumento ele continuaria na tela.
 */
export const inBox = query({
  args: { minLat: v.number(), minLon: v.number(), maxLat: v.number(), maxLon: v.number(), now: v.number(), viewer: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const rows = await ctx.db
      .query('alerts')
      .withIndex('by_lat', (q) => q.gte('lat', a.minLat).lte('lat', a.maxLat))
      .filter((q) => q.and(q.gte(q.field('lon'), a.minLon), q.lte(q.field('lon'), a.maxLon), q.gt(q.field('expiresAt'), a.now)))
      .take(500);
    return Promise.all(rows.map((r) => toAlert(ctx, r, a.viewer)));
  },
});

async function castVote(ctx: MutationCtx, userId: string, alertId: Id<'alerts'>, up: boolean, now: number) {
  const a = await ctx.db.get(alertId);
  if (!a || a.expiresAt <= now) throw new ConvexError({ status: 404, message: 'Alerta não encontrado' });
  if (a.reporter === userId) return 'own' as const;
  const prev = await ctx.db
    .query('alertVotes')
    .withIndex('by_alert_user', (q) => q.eq('alertId', alertId).eq('userId', userId))
    .unique();
  if (prev) return 'repeated' as const;
  const ttl = TTL_MIN[a.type]! * 60_000;
  // A mutation inteira é uma transação: voto e contadores entram juntos.
  await ctx.db.insert('alertVotes', { alertId, userId, up });
  if (up) await ctx.db.patch(alertId, { up: a.up + 1, expiresAt: Math.max(a.expiresAt, now + ttl) });
  else {
    const down = a.down + 1;
    await ctx.db.patch(alertId, { down, expiresAt: down - a.up >= 3 ? now : a.expiresAt - Math.round(ttl / 3) });
  }
  return 'ok' as const;
}

export const report = mutation({
  args: { userId: v.string(), type: v.string(), lat: v.number(), lon: v.number(), note: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, b) => {
    if (!Object.hasOwn(TTL_MIN, b.type)) throw new ConvexError({ status: 400, message: 'Tipo inválido' });
    if (b.note && b.note.length > 140) throw new ConvexError({ status: 400, message: 'Nota longa demais' });
    const now = Date.now();
    // Mesmo tipo a menos de ~80 m vira confirmação do alerta existente, não duplicata.
    const near = await ctx.db
      .query('alerts')
      .withIndex('by_lat', (q) => q.gt('lat', b.lat - 0.0008).lt('lat', b.lat + 0.0008))
      .filter((q) =>
        q.and(q.eq(q.field('type'), b.type), q.gt(q.field('expiresAt'), now), q.gt(q.field('lon'), b.lon - 0.0008), q.lt(q.field('lon'), b.lon + 0.0008)),
      )
      .first();
    if (near) {
      await castVote(ctx, b.userId, near._id, true, now);
      return toAlert(ctx, (await ctx.db.get(near._id))!, b.userId);
    }
    const id = await ctx.db.insert('alerts', {
      type: b.type,
      lat: b.lat,
      lon: b.lon,
      note: b.note ?? null,
      createdAt: now,
      expiresAt: now + TTL_MIN[b.type]! * 60_000,
      up: 0,
      down: 0,
      reporter: b.userId,
    });
    return toAlert(ctx, (await ctx.db.get(id))!, b.userId);
  },
});

export const vote = mutation({
  args: { userId: v.string(), alertId: v.id('alerts'), up: v.boolean() },
  handler: async (ctx, b) => {
    const result = await castVote(ctx, b.userId, b.alertId, b.up, Date.now());
    if (result === 'own') throw new ConvexError({ status: 403, message: 'Você não pode votar no próprio alerta' });
    if (result === 'repeated') throw new ConvexError({ status: 409, message: 'Você já votou neste alerta' });
    return toAlert(ctx, (await ctx.db.get(b.alertId))!, b.userId);
  },
});
