import type { AddressInfo } from 'node:net';
import { analyzeTrace, liveObservations, type PlanResponse } from '@wayboo/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { CROWD, db } from '../src/db';
import {
  apiClient,
  BACKFILL_MAX_MS,
  cleanupUsers,
  enableOptIn,
  firstLapStart,
  joinCoordArgs,
  lapSamples,
  parseLatLon,
  parseSimOptions,
  registerUser,
  SAMPLE_STEP_S,
  seededRandom,
  SimDriver,
  StateSchema,
  takeDue,
} from '../src/scripts/live-sim';
import { makeRoute, TZ } from './helpers';

const ROUTE = makeRoute();
const MIN = 60_000;

vi.mock('../src/providers/routing', () => ({ valhalla: { name: 'test', route: async () => [structuredClone(ROUTE)] } }));
vi.mock('../src/providers/geo-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/providers/geo-services')>()),
  currentWeather: async () => null,
}));

describe('geração das amostras', () => {
  it('uma volta percorre o trecho em ordem, a cada 2 s, no ritmo pedido', () => {
    const start = Date.UTC(2026, 11, 3, 12);
    const samples = lapSamples(ROUTE, 2.5, start, seededRandom(1));
    expect(samples[0]!.t).toBe(start);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.t).toBeGreaterThan(samples[i - 1]!.t);
      expect(samples[i]!.t - samples[i - 1]!.t).toBeLessThanOrEqual(SAMPLE_STEP_S * 1000);
    }
    const lapS = (samples.at(-1)!.t - start) / 1000;
    expect(lapS).toBeGreaterThan(ROUTE.baseDurationS * 2.5 * 0.9);
    expect(lapS).toBeLessThan(ROUTE.baseDurationS * 2.5 * 1.1);
    const [lon, lat] = ROUTE.geometry.at(-1)!;
    expect(samples.at(-1)).toMatchObject({ lat, lon });
  });

  it('a API mediria cada trecho perto do fator pedido', () => {
    const now = Date.UTC(2026, 11, 3, 12);
    const samples = lapSamples(ROUTE, 2.5, now - 10 * MIN, seededRandom(2)).filter((s) => s.t <= now);
    const obs = liveObservations(ROUTE, analyzeTrace(ROUTE, samples).observations, samples.at(-1)!.t, now, 0);
    expect(obs.length).toBeGreaterThan(5);
    for (const o of obs) {
      expect(Math.exp(o.x)).toBeGreaterThan(2.5 * 0.85);
      expect(Math.exp(o.x)).toBeLessThan(2.5 * 1.15);
    }
  });

  it('motoristas com sementes diferentes não mandam o mesmo rastro', () => {
    const a = lapSamples(ROUTE, 2, 0, seededRandom(1));
    const b = lapSamples(ROUTE, 2, 0, seededRandom(2));
    expect(a.at(-1)!.t).not.toBe(b.at(-1)!.t);
  });

  it('a primeira volta termina agora quando cabe na janela, senão começa 14 min antes', () => {
    const now = 100 * MIN;
    expect(firstLapStart(5 * MIN, now)).toBe(95 * MIN);
    expect(firstLapStart(30 * MIN, now)).toBe(now - BACKFILL_MAX_MS);
    expect(BACKFILL_MAX_MS).toBe(14 * MIN);
  });

  it('separa o que já passou do que ainda está no futuro', () => {
    const q = [1, 2, 3, 4].map((t) => ({ t, lat: 0, lon: 0 }));
    expect(takeDue(q, 2)).toEqual({ due: q.slice(0, 2), rest: q.slice(2) });
    expect(takeDue(q, 0)).toEqual({ due: [], rest: q });
    expect(takeDue(q, 9)).toEqual({ due: q, rest: [] });
  });

  it.each(['', '-23.5', '-23.5,abc', '91,0', '0,181', '1,2,3'])('recusa coordenada inválida: "%s"', (s) => {
    expect(() => parseLatLon(s, '--from')).toThrow('--from inválido');
  });

  it('aceita coordenada negativa separada da opção', () => {
    expect(joinCoordArgs(['--from', '-23.5,-46.6', '--to', '-23.6,-46.7', '--users', '3', '--cleanup'])).toEqual([
      '--from=-23.5,-46.6',
      '--to=-23.6,-46.7',
      '--users',
      '3',
      '--cleanup',
    ]);
    expect(joinCoordArgs(['--from=-23.5,-46.6', '--to'])).toEqual(['--from=-23.5,-46.6', '--to']);
  });

  const valid = { api: 'https://api.example', from: '-23.56,-46.65', to: '-23.57,-46.66', users: '3', minutes: '15', slowdown: '2.5', tz: TZ };

  it('valida as opções e converte números e coordenadas', () => {
    expect(parseSimOptions({ ...valid, cleanup: false, state: 'x.json' })).toEqual({
      api: 'https://api.example',
      from: { lat: -23.56, lon: -46.65 },
      to: { lat: -23.57, lon: -46.66 },
      users: 3,
      minutes: 15,
      slowdown: 2.5,
      tz: TZ,
    });
  });

  it.each([
    ['api', undefined],
    ['api', 'ftp://api.example'],
    ['from', '-23.56'],
    ['users', '1'],
    ['users', '2.5'],
    ['minutes', '0'],
    ['slowdown', '1'],
    ['tz', ''],
  ])('recusa --%s %s', (name, v) => {
    expect(() => parseSimOptions({ ...valid, [name]: v })).toThrow(`--${name}`);
  });

  it('o estado precisa ter a URL da API e a lista de usuários', () => {
    expect(StateSchema.safeParse({ api: 'http://localhost:8787', users: [{ userId: 'u', token: 't' }] }).success).toBe(true);
    expect(StateSchema.safeParse({ api: 'http://localhost:8787', users: {} }).success).toBe(false);
    expect(StateSchema.safeParse({ users: [] }).success).toBe(false);
  });

  it('lê lat,lon com espaços', () => {
    expect(parseLatLon(' -23.56 , -46.65 ', '--from')).toEqual({ lat: -23.56, lon: -46.65 });
  });
});

describe('motorista sintético', () => {
  /** API falsa que devolve um plano com `ROUTE` e guarda as chamadas. */
  function fakeApi() {
    const calls: { method: string; path: string; body?: { samples?: { t: number }[]; t?: number } }[] = [];
    let trips = 0;
    const api = (async (_token: string | null, method: string, path: string, body?: object) => {
      calls.push({ method, path, body: body as never });
      if (path === '/plan') return { planId: 'p', routes: [{ route: ROUTE }] };
      if (path === '/trips') return { tripId: `trip-${++trips}` };
      return {};
    }) as Parameters<typeof SimDriver.create>[0];
    return { api, calls };
  }
  const opts = { from: { lat: 0, lon: 0 }, to: { lat: 0, lon: 0 }, timeZone: TZ, slowdown: 2, random: seededRandom(1) };

  it('a primeira volta já chega percorrida; as seguintes andam com o relógio, cada uma numa viagem nova', async () => {
    const { api, calls } = fakeApi();
    const driver = await SimDriver.create(api, { userId: 'u', token: 't' }, opts);
    const now = Date.UTC(2026, 11, 3, 12);
    await driver.tick(now);
    const first = calls.filter((c) => c.path === '/trips/trip-1/samples').flatMap((c) => c.body!.samples!);
    expect(calls.find((c) => c.path === '/trips')?.body?.t).toBe(now);
    expect(first.at(-1)!.t).toBe(now);
    expect(now - first[0]!.t).toBeGreaterThan(ROUTE.baseDurationS * 2 * 0.9 * 1000);

    // Volta nova: nova viagem, amostras só até o instante do envio.
    await driver.tick(now + 15_000);
    await driver.tick(now + 30_000);
    const second = calls.filter((c) => c.path === '/trips/trip-2/samples').flatMap((c) => c.body!.samples!);
    expect(calls.filter((c) => c.path === '/trips')).toHaveLength(2);
    expect(second[0]!.t).toBe(now + 15_000);
    expect(second.at(-1)!.t).toBeLessThanOrEqual(now + 30_000);
    expect(second.length).toBeGreaterThan(5);
    // Nunca encerra a viagem.
    expect(calls.some((c) => c.path.endsWith('/finish'))).toBe(false);
  });

  it('escolhe a rota com os mesmos trechos da referência', async () => {
    const other = makeRoute([-46.6, -23.5], [-46.61, -23.52]);
    const api = (async (_t: string | null, _m: string, path: string) =>
      path === '/plan' ? { planId: 'p', routes: [{ route: other }, { route: ROUTE }] } : {}) as Parameters<typeof SimDriver.create>[0];
    const driver = await SimDriver.create(api, { userId: 'u', token: 't' }, opts, ROUTE);
    expect(driver.route).toBe(ROUTE);
    await expect(SimDriver.create(api, { userId: 'u', token: 't' }, opts, makeRoute([-46.7, -23.6], [-46.71, -23.61]))).rejects.toThrow(
      'rotas diferentes',
    );
  });
});

describe('simulate-live contra a API', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let base: string;
  beforeAll(async () => {
    app = await buildApp({ logger: false });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });
  afterAll(() => app.close());

  const [lon0, lat0] = ROUTE.geometry[0]!;
  const [lon1, lat1] = ROUTE.geometry.at(-1)!;
  const opts = (seed: number) => ({ from: { lat: lat0, lon: lon0 }, to: { lat: lat1, lon: lon1 }, timeZone: TZ, slowdown: 2, random: seededRandom(seed) });
  const countOf = (table: string, where: string, ids: string[]) =>
    ids.reduce((n, id) => n + Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(id) as { n: number }).n), 0);

  it('3 motoristas publicam o trecho lento no primeiro envio, e --cleanup apaga tudo deles', async () => {
    const api = apiClient(`${base}/`);
    const drivers: SimDriver[] = [];
    const newUser = async () => {
      const user = await registerUser(api);
      await enableOptIn(api, user);
      return user;
    };
    for (let i = 0; i < 3; i++) drivers.push(await SimDriver.create(api, await newUser(), opts(i + 1), drivers[0]?.route));
    const now = Date.now();
    for (const d of drivers) expect(await d.tick(now)).toBeGreaterThan(100);
    // A primeira volta coube toda no passado: o envio seguinte abre outra viagem com o mesmo plano, ainda com a anterior ativa.
    for (const d of drivers) expect(await d.tick(Date.now())).toBeGreaterThanOrEqual(1);

    const observer = await registerUser(api);
    const p = await api<PlanResponse>(observer.token, 'POST', '/plan', { origin: opts(0).from, destination: opts(0).to, timeZone: TZ });
    const eta = p.routes[0]!.eta;
    expect(eta.liveShare).toBeGreaterThan(0);
    expect(eta.factors.find((f) => f.kind === 'live')?.deltaS).toBeGreaterThan(60);
    expect(p.routes[0]!.slowSpots.length).toBeGreaterThan(0);
    for (const s of p.routes[0]!.slowSpots) expect(s).toMatchObject({ live: true, when: 'Agora', observations: 3 });

    const ids = drivers.map((d) => d.user.userId);
    expect(countOf('live_obs', 'user_id = ?', ids)).toBeGreaterThan(0);
    expect(countOf('trips', "user_id = ? AND status = 'active'", ids)).toBe(6);
    const tripIds = (db.prepare(`SELECT id FROM trips WHERE user_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { id: string }[]).map((t) => t.id);
    expect(countOf('samples', 'trip_id = ?', tripIds)).toBeGreaterThan(300);

    expect(await cleanupUsers(api, drivers.map((d) => d.user))).toEqual([]);
    for (const table of ['live_obs', 'trips', 'plans', 'privacy', 'devices', 'stats']) expect(countOf(table, 'user_id = ?', ids)).toBe(0);
    expect(countOf('samples', 'trip_id = ?', tripIds)).toBe(0);
    expect(countOf('trip_legs', 'trip_id = ?', tripIds)).toBe(0);
    // As viagens nunca são encerradas: nada vai para o agregado, que não sai com o cleanup.
    expect(countOf('stats', 'user_id = ?', [CROWD])).toBe(0);
    // Rodar de novo com os mesmos tokens (já revogados) não falha.
    expect(await cleanupUsers(api, drivers.map((d) => d.user))).toEqual([]);
  });

  it('cleanup informa quem não conseguiu apagar', async () => {
    const api = apiClient(base, async () => new Response('erro', { status: 500 }));
    expect(await cleanupUsers(api, [{ userId: 'u1', token: 't' }])).toEqual(['u1']);
  });
});
