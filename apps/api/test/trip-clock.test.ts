import { simulateDrive, type PlanResponse, type Route, type TraceSample } from '@wayboo/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { db } from '../src/db';
import { client, makeRoute, TZ, type User } from './helpers';

/**
 * As etapas da viagem se separam pelo relógio do aparelho, o mesmo das amostras (#139).
 * O relógio do servidor é o do teste; o do aparelho anda `skew` à frente dele.
 */

const A = makeRoute([-46.65, -23.56], [-46.62, -23.59]);
// Começa no fim de A e segue para outro lado: amostras de uma etapa não casam com a rota da outra.
const B = makeRoute([-46.62, -23.59], [-46.58, -23.6]);
const MIN = 60_000;
const routing = vi.hoisted(() => ({ next: null as Route | null }));

vi.mock('../src/providers/routing', () => ({ valhalla: { name: 'test', route: async () => [structuredClone(routing.next!)] } }));
vi.mock('../src/providers/geo-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/providers/geo-services')>()),
  currentWeather: async () => null,
}));

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp({ logger: false });
});
afterAll(() => app.close());
beforeEach(() => {
  db.exec('DELETE FROM live_obs');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 24, 15, 0));
});
afterEach(() => vi.useRealTimers());

const { register, call } = client(() => app, A);

async function planOn(user: User, route: Route): Promise<PlanResponse> {
  routing.next = route;
  const [lon0, lat0] = route.geometry[0]!;
  const [lon1, lat1] = route.geometry.at(-1)!;
  const res = await call<PlanResponse>(user, 'POST', '/plan', { origin: { lat: lat0, lon: lon0 }, destination: { lat: lat1, lon: lon1 }, timeZone: TZ });
  expect(res.status).toBe(200);
  return res.body;
}

/** Rastro a 1,8× o tempo do roteador, no relógio real (o do servidor). */
const driveOn = (route: Route, startAt: number): TraceSample[] => [
  ...simulateDrive(
    route,
    route.segments.map((s) => s.baseDurationS * 1.8),
    startAt,
    2,
  ),
];

type LiveRow = { seg: string; t: number; x: number };
const liveOf = (userId: string) =>
  (db.prepare('SELECT seg, t, x FROM live_obs WHERE user_id = ? ORDER BY seg, t').all(userId) as LiveRow[]).map((r) => ({ ...r }));

/**
 * Viagem em A com recálculo para B no fim de A. Cada etapa chega num lote logo depois da última amostra dela.
 * `sendT` falso imita a versão do app que não manda o `t` do aparelho.
 */
async function tripWithReroute(skew: number, sendT = true) {
  const user = await register();
  await call(user, 'PUT', '/privacy', { shareCrowd: true });
  const deviceT = (t: number) => (sendT ? { t: t + skew } : {});
  const onDevice = (samples: TraceSample[]) => samples.map((s) => ({ ...s, t: s.t + skew }));

  const pA = await planOn(user, A);
  const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: pA.planId, routeIndex: 0, timeZone: TZ, ...deviceT(Date.now()) });
  const legA = driveOn(A, Date.now() + 1000);
  vi.setSystemTime(legA.at(-1)!.t + 1000);
  expect((await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples: onDevice(legA) })).status).toBe(200);

  const pB = await planOn(user, B);
  // O fix que saiu da rota é o último de A: a etapa nova começa nele.
  const rerouted = await call(user, 'POST', `/trips/${trip.tripId}/reroute`, { planId: pB.planId, routeIndex: 0, ...deviceT(legA.at(-1)!.t) });
  expect(rerouted.status).toBe(200);
  const legB = driveOn(B, legA.at(-1)!.t + 2000);
  vi.setSystemTime(legB.at(-1)!.t + 1000);
  expect((await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples: onDevice(legB) })).status).toBe(200);

  const finished = (await call<{ learnedSegments: number; arrived: boolean }>(user, 'POST', `/trips/${trip.tripId}/finish`)).body;
  return { learnedSegments: finished.learnedSegments, arrived: finished.arrived, live: liveOf(user.userId) };
}

describe('etapas da viagem e relógio do aparelho', () => {
  const segsA = new Set(A.segments.map((s) => s.key));
  const segsB = new Set(B.segments.map((s) => s.key));

  it('com o aparelho 10 min atrasado ou adiantado, finishTrip e o ao vivo medem os mesmos trechos que com o relógio certo', async () => {
    const right = await tripWithReroute(0);
    // Os dois lados contribuem: um corte errado tiraria trechos de A ou de B.
    expect(right.live.some((r) => segsA.has(r.seg))).toBe(true);
    expect(right.live.some((r) => segsB.has(r.seg))).toBe(true);
    expect(right.arrived).toBe(true);
    expect(right.learnedSegments).toBeGreaterThan(0);

    for (const skew of [-10 * MIN, 10 * MIN]) {
      vi.setSystemTime(Date.UTC(2026, 10, 24, 15, 0));
      expect(await tripWithReroute(skew), `relógio ${skew / MIN} min`).toEqual(right);
    }
  });

  it('sem o t do app, as etapas seguem o relógio do servidor', async () => {
    const legacy = await tripWithReroute(0, false);
    expect(legacy.arrived).toBe(true);
    expect(legacy.live.some((r) => segsA.has(r.seg))).toBe(true);
    expect(legacy.live.some((r) => segsB.has(r.seg))).toBe(true);
  });

  describe('o início gravado da etapa nova', () => {
    const legStarts = (tripId: string) =>
      (db.prepare('SELECT device_started_at FROM trip_legs WHERE trip_id = ? ORDER BY seq').all(tripId) as { device_started_at: number | null }[]).map(
        (l) => l.device_started_at,
      );
    async function started(t?: number) {
      const user = await register();
      const p = await planOn(user, A);
      const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: p.planId, routeIndex: 0, timeZone: TZ, ...(t ? { t } : {}) });
      const reroute = (extra: object) => call(user, 'POST', `/trips/${trip.tripId}/reroute`, { planId: p.planId, routeIndex: 0, ...extra });
      return { trip, reroute };
    }

    it('não volta antes da etapa atual quando o relógio do aparelho recua', async () => {
      const t0 = Date.now() + 10 * MIN;
      const { trip, reroute } = await started(t0);
      vi.setSystemTime(Date.now() + 2 * MIN);
      await reroute({ t: t0 + 2 * MIN });
      expect((await reroute({ t: t0 + MIN })).status).toBe(200);
      expect(legStarts(trip.tripId)).toEqual([t0, t0 + 2 * MIN, t0 + 2 * MIN]);
    });

    it('um t de início adiantado em relação às amostras não empurra o início do recálculo', async () => {
      const t0 = Date.now();
      // O início chega 3 min à frente do relógio das amostras; o recálculo, no relógio delas.
      const { trip, reroute } = await started(t0 + 3 * MIN);
      vi.setSystemTime(t0 + MIN);
      await reroute({ t: t0 + MIN });
      expect(legStarts(trip.tripId)).toEqual([t0 + 3 * MIN, t0 + MIN]);
    });

    it('viagem iniciada sem o t fica no relógio do servidor mesmo se o reroute mandar o t', async () => {
      const { trip, reroute } = await started();
      await reroute({ t: Date.now() + 10 * MIN });
      expect(legStarts(trip.tripId)).toEqual([null, null]);
    });

    it('viagem iniciada com o t estima o início pela defasagem quando o reroute não manda', async () => {
      const { trip, reroute } = await started(Date.now() - 10 * MIN);
      vi.setSystemTime(Date.now() + 3 * MIN);
      await reroute({});
      expect(legStarts(trip.tripId)).toEqual([Date.now() - 13 * MIN, Date.now() - 10 * MIN]);
    });
  });

  it('um t muito à frente da hora estimada do aparelho fica limitado', async () => {
    const user = await register();
    const p = await planOn(user, A);
    const t0 = Date.now() - 10 * MIN;
    const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: p.planId, routeIndex: 0, timeZone: TZ, t: t0 });
    await call(user, 'POST', `/trips/${trip.tripId}/reroute`, { planId: p.planId, routeIndex: 0, t: t0 + 24 * 60 * MIN });
    const starts = db.prepare('SELECT device_started_at FROM trip_legs WHERE trip_id = ? ORDER BY seq').all(trip.tripId) as { device_started_at: number }[];
    expect(starts.map((l) => l.device_started_at)).toEqual([t0, t0 + 5 * MIN]);
  });

  it('etapa gravada sem o início do aparelho numa viagem ancorada nele usa a defasagem', async () => {
    const right = await tripWithReroute(-10 * MIN);
    vi.setSystemTime(Date.UTC(2026, 10, 24, 15, 0));
    // Como se uma versão anterior da API tivesse gravado o recálculo: sem `device_started_at`.
    const user = await register();
    await call(user, 'PUT', '/privacy', { shareCrowd: true });
    const pA = await planOn(user, A);
    const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: pA.planId, routeIndex: 0, timeZone: TZ, t: Date.now() - 10 * MIN });
    const legA = driveOn(A, Date.now() + 1000);
    vi.setSystemTime(legA.at(-1)!.t + 1000);
    await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples: legA.map((s) => ({ ...s, t: s.t - 10 * MIN })) });
    const pB = await planOn(user, B);
    vi.setSystemTime(legA.at(-1)!.t);
    await call(user, 'POST', `/trips/${trip.tripId}/reroute`, { planId: pB.planId, routeIndex: 0 });
    db.prepare('UPDATE trip_legs SET device_started_at = NULL WHERE trip_id = ? AND seq = 1').run(trip.tripId);
    const legB = driveOn(B, legA.at(-1)!.t + 2000);
    vi.setSystemTime(legB.at(-1)!.t + 1000);
    await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples: legB.map((s) => ({ ...s, t: s.t - 10 * MIN })) });
    const finished = (await call<{ learnedSegments: number; arrived: boolean }>(user, 'POST', `/trips/${trip.tripId}/finish`)).body;
    expect({ learnedSegments: finished.learnedSegments, arrived: finished.arrived, live: liveOf(user.userId) }).toEqual(right);
  });

  it('etapa gravada sem o início do aparelho não começa antes da anterior', async () => {
    // Etapas A, B e A de novo; o rastro inteiro é em A. `legacy` imita uma versão anterior da API gravando o
    // segundo recálculo em T+80 s, antes do início do primeiro (T+120 s, no relógio do aparelho).
    async function run(legacy: boolean) {
      vi.setSystemTime(Date.UTC(2026, 10, 24, 15, 0));
      const t0 = Date.now();
      const user = await register();
      const pA = await planOn(user, A);
      const pB = await planOn(user, B);
      const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: pA.planId, routeIndex: 0, timeZone: TZ, t: t0 });
      vi.setSystemTime(t0 + 60_000);
      await call(user, 'POST', `/trips/${trip.tripId}/reroute`, { planId: pB.planId, routeIndex: 0, t: t0 + 120_000 });
      vi.setSystemTime(t0 + (legacy ? 80_000 : 120_000));
      await call(user, 'POST', `/trips/${trip.tripId}/reroute`, { planId: pA.planId, routeIndex: 0, t: t0 + 120_000 });
      if (legacy) db.prepare('UPDATE trip_legs SET device_started_at = NULL WHERE trip_id = ? AND seq = 2').run(trip.tripId);
      const samples = driveOn(A, t0 + 1000);
      vi.setSystemTime(samples.at(-1)!.t + 1000);
      await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples });
      return (await call<{ learnedSegments: number; arrived: boolean }>(user, 'POST', `/trips/${trip.tripId}/finish`)).body;
    }
    // Sem a correção, a terceira etapa começaria em T+75 s e analisaria de novo o trecho que a primeira já analisou.
    expect(await run(true)).toEqual(await run(false));
  });

  it('um lote que chega atrasado entra no ao vivo com o instante em que o trecho terminou', async () => {
    for (const skew of [-10 * MIN, 0, 10 * MIN]) {
      vi.setSystemTime(Date.UTC(2026, 10, 24, 15, 0));
      const user = await register();
      await call(user, 'PUT', '/privacy', { shareCrowd: true });
      const p = await planOn(user, A);
      const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: p.planId, routeIndex: 0, timeZone: TZ, t: Date.now() + skew });
      const samples = driveOn(A, Date.now() + 1000);
      const lastT = samples.at(-1)!.t;
      // Sem rede no fim: o rastro inteiro chega 8 min depois da última amostra.
      vi.setSystemTime(lastT + 8 * MIN);
      await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples: samples.map((s) => ({ ...s, t: s.t + skew })) });
      const live = liveOf(user.userId);
      expect(live.length, `relógio ${skew / MIN} min`).toBeGreaterThan(0);
      expect(Math.max(...live.map((r) => r.t)), `relógio ${skew / MIN} min`).toBeLessThanOrEqual(lastT);
      expect(Math.max(...live.map((r) => r.t))).toBeGreaterThan(lastT - MIN);
    }
  });
});
