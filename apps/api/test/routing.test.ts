import type { Coord } from '@wayboo/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { MAX_TRACES_IN_FLIGHT, valhalla } from '../src/providers/routing';
import type { HttpError } from '../src/providers/http';
import { encodePolyline } from './helpers';

const shape: Coord[] = Array.from({ length: 11 }, (_, i): Coord => [-46.65 + i * 0.001, -23.56]);
const OPTIONS = { avoidTolls: false, avoidHighways: false, avoidFerries: false };

/** Resposta nativa do Valhalla com `turn_lanes` ligado. */
const ROUTE = {
  trip: {
    legs: [
      {
        shape: encodePolyline(shape),
        maneuvers: [
          { type: 1, street_names: ['Rua A'], length: 0.5, time: 40, begin_shape_index: 0, end_shape_index: 5 },
          {
            type: 15,
            street_names: ['Rua B'],
            length: 0.5,
            time: 40,
            begin_shape_index: 5,
            end_shape_index: 10,
            lanes: [{ directions: 8, active: 8 }, { directions: 10, valid: 8 }, { directions: 2 }],
          },
          { type: 4, length: 0, time: 0, begin_shape_index: 10, end_shape_index: 10 },
        ],
      },
    ],
    summary: { length: 1, time: 80 },
  },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Resposta do `/trace_attributes` para um shape: o `edge_walk` devolve o mesmo shape. */
const traceOf = (encoded: string, edges: unknown[]) => ({ shape: encoded, edges, units: 'kilometers' });

let routeResponse: unknown = ROUTE;
/** Atraso da resposta do `/route`, em ms (com relógio falso nos testes que usam). */
let routeDelayMs = 0;
let traceHandler: (body: Record<string, unknown>) => Response = (b) => json(traceOf(String(b.encoded_polyline), []));
const bodies: Record<string, unknown>[] = [];
const traces: Record<string, unknown>[] = [];
/** Caminho e instante de cada chamada ao Valhalla, na ordem. */
const calls: { path: string; t: number }[] = [];
beforeEach(() => {
  bodies.length = 0;
  traces.length = 0;
  calls.length = 0;
  routeResponse = ROUTE;
  routeDelayMs = 0;
  traceHandler = (b) => json(traceOf(String(b.encoded_polyline), []));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ path: new URL(url).pathname, t: Date.now() });
      if (url === `${config.valhallaUrl}/route`) {
        bodies.push(body);
        if (routeDelayMs) await new Promise((r) => setTimeout(r, routeDelayMs));
        return json(routeResponse);
      }
      if (url === `${config.valhallaUrl}/trace_attributes`) {
        traces.push(body);
        return traceHandler(body);
      }
      throw new Error(`fetch inesperado: ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const route = () => valhalla.route([{ lat: -23.56, lon: -46.65 }, { lat: -23.56, lon: -46.64 }], OPTIONS, 0);

describe('roteador Valhalla: faixas', () => {
  it('pede as faixas por manobra', async () => {
    await route();
    expect(bodies[0]).toMatchObject({ turn_lanes: true });
  });

  it('leva as faixas da manobra para a rota', async () => {
    const [r] = await route();
    expect(r!.maneuvers[1]!.lanes).toEqual([{ directions: 8, active: 8 }, { directions: 10, valid: 8 }, { directions: 2 }]);
  });

  it('manobra sem faixas na resposta fica sem faixas', async () => {
    const [r] = await route();
    expect(r!.maneuvers[0]!.lanes).toBeUndefined();
    expect('lanes' in r!.maneuvers[0]!).toBe(false);
  });
});

describe('roteador Valhalla: limite de velocidade', () => {
  it('pede os limites da perna ao trace_attributes com edge_walk', async () => {
    await route();
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({
      encoded_polyline: ROUTE.trip.legs[0]!.shape,
      shape_match: 'edge_walk',
      costing: 'auto',
      units: 'kilometers',
      filters: { action: 'include', attributes: expect.arrayContaining(['edge.speed_limit', 'edge.begin_shape_index', 'edge.end_shape_index', 'shape']) },
    });
  });

  it('leva os limites conhecidos para a rota', async () => {
    traceHandler = (b) =>
      json(
        traceOf(String(b.encoded_polyline), [
          { speed_limit: 60, begin_shape_index: 0, end_shape_index: 5 },
          { begin_shape_index: 5, end_shape_index: 10 },
        ]),
      );
    const [r] = await route();
    expect(r!.speedLimits).toEqual([{ beginIdx: 0, endIdx: 5, kmh: 60 }]);
  });

  it('desloca os índices de cada perna para a geometria da rota', async () => {
    const leg2: Coord[] = Array.from({ length: 6 }, (_, i): Coord => [-46.64, -23.56 + i * 0.001]);
    routeResponse = {
      trip: {
        legs: [
          ROUTE.trip.legs[0],
          {
            shape: encodePolyline(leg2),
            maneuvers: [
              { type: 1, length: 0.5, time: 40, begin_shape_index: 0, end_shape_index: 5 },
              { type: 4, length: 0, time: 0, begin_shape_index: 5, end_shape_index: 5 },
            ],
          },
        ],
        summary: { length: 1.5, time: 120 },
      },
    };
    traceHandler = (b) => {
      const first = b.encoded_polyline === ROUTE.trip.legs[0]!.shape;
      return json(traceOf(String(b.encoded_polyline), [{ speed_limit: first ? 50 : 40, begin_shape_index: 0, end_shape_index: first ? 10 : 5 }]));
    };
    const [r] = await valhalla.route(
      [{ lat: -23.56, lon: -46.65 }, { lat: -23.56, lon: -46.64 }, { lat: -23.555, lon: -46.64 }],
      OPTIONS,
      0,
    );
    // A segunda perna começa no ponto 10, que repete o fim da primeira.
    expect(r!.geometry).toHaveLength(16);
    expect(r!.speedLimits).toEqual([
      { beginIdx: 0, endIdx: 10, kmh: 50 },
      { beginIdx: 10, endIdx: 15, kmh: 40 },
    ]);
  });

  it('divide a perna longa em pedaços e junta os limites', async () => {
    // Três pontos a ~100 km um do outro: com pedaços de até 150 km, são dois pedaços que dividem o ponto 1.
    const long: Coord[] = [
      [-46.65, -23.56],
      [-46.65, -22.66],
      [-46.65, -21.76],
    ];
    routeResponse = {
      trip: {
        legs: [
          {
            shape: encodePolyline(long),
            maneuvers: [
              { type: 1, length: 200, time: 7200, begin_shape_index: 0, end_shape_index: 2 },
              { type: 4, length: 0, time: 0, begin_shape_index: 2, end_shape_index: 2 },
            ],
          },
        ],
        summary: { length: 200, time: 7200 },
      },
    };
    traceHandler = (b) => json(traceOf(String(b.encoded_polyline), [{ speed_limit: 110, begin_shape_index: 0, end_shape_index: 1 }]));
    const [r] = await route();
    expect(traces.map((t) => t.encoded_polyline)).toEqual([encodePolyline(long.slice(0, 2)), encodePolyline(long.slice(1, 3))]);
    expect(r!.speedLimits).toEqual([{ beginIdx: 0, endIdx: 2, kmh: 110 }]);
  });

  it('quem só precisa da geometria pula a consulta de limites', async () => {
    const [r] = await valhalla.route([{ lat: -23.56, lon: -46.65 }, { lat: -23.56, lon: -46.64 }], OPTIONS, 0, { speedLimits: false });
    expect(traces).toHaveLength(0);
    expect(r!.speedLimits).toBeUndefined();
  });

  it('falha no trace_attributes não derruba a rota', async () => {
    traceHandler = () => new Response('falhou', { status: 500 });
    const [r] = await route();
    expect(r!.maneuvers).toHaveLength(3);
    expect(r!.speedLimits).toBeUndefined();
  });

  it('descarta os limites se o shape devolvido tiver os mesmos pontos em outra ordem', async () => {
    traceHandler = () =>
      json(traceOf(encodePolyline([...shape].reverse()), [{ speed_limit: 60, begin_shape_index: 0, end_shape_index: 10 }]));
    const [r] = await route();
    expect(r!.speedLimits).toBeUndefined();
  });

  it('com muitas consultas em voo, pula as excedentes em vez de enfileirar', async () => {
    // 12 pontos a ~100 km um do outro: 11 pedaços, mais que o teto de consultas simultâneas.
    const long: Coord[] = Array.from({ length: 12 }, (_, i): Coord => [-46.65, -23.56 + i * 0.9]);
    routeResponse = {
      trip: {
        legs: [
          {
            shape: encodePolyline(long),
            maneuvers: [
              { type: 1, length: 1100, time: 40000, begin_shape_index: 0, end_shape_index: 11 },
              { type: 4, length: 0, time: 0, begin_shape_index: 11, end_shape_index: 11 },
            ],
          },
        ],
        summary: { length: 1100, time: 40000 },
      },
    };
    traceHandler = (b) => json(traceOf(String(b.encoded_polyline), [{ speed_limit: 110, begin_shape_index: 0, end_shape_index: 1 }]));
    const [r] = await route();
    expect(traces).toHaveLength(MAX_TRACES_IN_FLIGHT);
    // Os pedaços consultados vêm primeiro; os pulados ficam sem limite.
    expect(r!.speedLimits).toEqual([{ beginIdx: 0, endIdx: MAX_TRACES_IN_FLIGHT, kmh: 110 }]);
  });

  it('com a rota demorada, a consulta dos limites recebe só o que sobra do prazo do app', async () => {
    vi.useFakeTimers();
    // O `fetchJson` cancela cada chamada com `AbortSignal.timeout`; o espião registra o prazo dado a ela.
    const timeouts = vi.spyOn(AbortSignal, 'timeout');
    try {
      routeDelayMs = 19_500;
      const pending = route();
      await vi.advanceTimersByTimeAsync(routeDelayMs);
      await pending;
      // `/route` com os 20 s inteiros; os limites terminam até 23 s, então sobram 3,5 s dos 4 s de costume.
      expect(timeouts.mock.calls).toEqual([[20_000], [3500]]);
    } finally {
      timeouts.mockRestore();
      vi.useRealTimers();
    }
  });

  it('descarta os limites se o shape devolvido não bater com o da rota', async () => {
    traceHandler = () =>
      json(traceOf(encodePolyline(shape.slice(0, 5)), [{ speed_limit: 60, begin_shape_index: 0, end_shape_index: 4 }]));
    const [r] = await route();
    expect(r!.speedLimits).toBeUndefined();
  });
});

describe('roteador Valhalla: fila de 1 req/s', () => {
  const A = [{ lat: -23.56, lon: -46.65 }, { lat: -23.56, lon: -46.64 }];

  /** `routing.ts` cria a fila ao ser importado: cada teste importa de novo com `VALHALLA_MAX_RPS=1`. */
  async function limited() {
    vi.stubEnv('VALHALLA_MAX_RPS', '1');
    vi.resetModules();
    const { valhalla: v } = await import('../src/providers/routing');
    vi.useFakeTimers();
    return v;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('vale 1 req/s por padrão só no servidor público, que recusa outro valor', async () => {
    const maxRps = async (vars: Record<string, string>) => {
      for (const [k, val] of Object.entries(vars)) vi.stubEnv(k, val);
      vi.resetModules();
      return (await import('../src/config')).config.valhallaMaxRps;
    };
    expect(await maxRps({})).toBe(0);
    expect(await maxRps({ VALHALLA_URL: 'https://valhalla1.openstreetmap.de/' })).toBe(1);
    expect(await maxRps({ VALHALLA_MAX_RPS: '0.5' })).toBe(0.5);
    await expect(maxRps({ VALHALLA_MAX_RPS: '2' })).rejects.toThrow('VALHALLA_MAX_RPS');
    await expect(maxRps({ VALHALLA_MAX_RPS: '0' })).rejects.toThrow('VALHALLA_MAX_RPS');
    await expect(maxRps({ VALHALLA_URL: 'valhalla1.openstreetmap.de' })).rejects.toThrow('VALHALLA_URL');
    await expect(maxRps({ VALHALLA_URL: 'ftp://valhalla.test' })).rejects.toThrow('VALHALLA_URL');
  });

  it('faz uma chamada por segundo e põe as rotas na frente dos limites de velocidade', async () => {
    const v = await limited();
    const start = Date.now();
    const done = Promise.all([v.route(A, OPTIONS, 0), v.route(A, OPTIONS, 0)]);
    await vi.advanceTimersByTimeAsync(3000);
    await done;
    expect(calls.map((c) => [c.path, c.t - start])).toEqual([
      ['/route', 0],
      ['/route', 1000],
      ['/trace_attributes', 2000],
      ['/trace_attributes', 3000],
    ]);
  });

  it('a espera na fila sai do prazo do /route', async () => {
    const v = await limited();
    const timeouts = vi.spyOn(AbortSignal, 'timeout');
    try {
      const done = Promise.all([v.route(A, OPTIONS, 0, { speedLimits: false }), v.route(A, OPTIONS, 0, { speedLimits: false })]);
      await vi.advanceTimersByTimeAsync(1000);
      await done;
      expect(timeouts.mock.calls).toEqual([[20_000], [19_000]]);
    } finally {
      timeouts.mockRestore();
    }
  });

  it('com a fila mais longa que o prazo, a rota responde 503 na hora', async () => {
    const v = await limited();
    // Prazo padrão de 5 s: seis rotas cabem (0 a 5 s), a sétima não.
    const results = Array.from({ length: 7 }, () =>
      v.route(A, OPTIONS, 0, { speedLimits: false }).then(
        () => 'ok',
        (e: HttpError) => e,
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    const err = (await results[6]) as HttpError;
    expect(err.status).toBe(503);
    expect(err.headers).toEqual({ 'retry-after': '5' });
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await Promise.all(results)).slice(0, 6)).toEqual(Array(6).fill('ok'));
    expect(calls).toHaveLength(6);
  });

  it('limite de velocidade que não cabe no prazo fica de fora sem atrasar a rota', async () => {
    traceHandler = (b) => json(traceOf(String(b.encoded_polyline), [{ speed_limit: 60, begin_shape_index: 0, end_shape_index: 10 }]));
    const v = await limited();
    let first: Awaited<ReturnType<typeof v.route>> | undefined;
    const all = Promise.all(
      Array.from({ length: 5 }, (_, i) => v.route(A, OPTIONS, 0).then((r) => (i === 0 ? (first = r) : r))),
    );
    // A primeira rota sai em 0 s; o limite dela esperaria as outras quatro rotas (5 s, acima dos 3 s do prazo).
    await vi.advanceTimersByTimeAsync(0);
    expect(first?.[0]!.speedLimits).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    const routes = await all;
    expect(routes.map((r) => r[0]!.speedLimits !== undefined)).toEqual([false, false, true, true, true]);
  });
});
