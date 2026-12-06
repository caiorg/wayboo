// Mede a mesma operação no Convex self-hosted e na API Fastify + SQLite, as duas na mesma máquina.
// Uso: CONVEX_URL=http://127.0.0.1:3210 API_URL=http://127.0.0.1:8799 node bench.ts
import { randomBytes } from 'node:crypto';
import { ConvexClient, ConvexHttpClient } from 'convex/browser';
import { anyApi } from 'convex/server';

const CONVEX_URL = process.env.CONVEX_URL ?? 'http://127.0.0.1:3210';
const API_URL = process.env.API_URL ?? 'http://127.0.0.1:8799';
const N = Number(process.env.N ?? 300);
const SEED = Number(process.env.SEED ?? 2000);
const REACTIVE = Number(process.env.REACTIVE ?? 50);
const api = anyApi;

// Caixa de São Paulo; a consulta usa uma janela de ~10 km, como a tela do mapa.
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const spot = () => ({ lat: rand(-23.75, -23.35), lon: rand(-46.85, -46.45) });
const box = (c: { lat: number; lon: number }) => ({ minLat: c.lat - 0.05, maxLat: c.lat + 0.05, minLon: c.lon - 0.05, maxLon: c.lon + 0.05 });

function stats(name: string, ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!.toFixed(2);
  console.log(`${name.padEnd(34)} n=${String(s.length).padStart(4)}  p50=${q(0.5)} ms  p95=${q(0.95)} ms  p99=${q(0.99)} ms`);
}

async function time<T>(fn: () => Promise<T>): Promise<number> {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
}

async function benchConvex() {
  const http = new ConvexHttpClient(CONVEX_URL);
  for (let i = 0; i < SEED; i++) await http.mutation(api.alerts.report, { userId: `seed-${i % 50}`, type: 'hazard', ...spot() });
  const writes: number[] = [];
  for (let i = 0; i < N; i++) writes.push(await time(() => http.mutation(api.alerts.report, { userId: 'bench', type: 'traffic', ...spot() })));
  stats('Convex HTTP mutation report', writes);
  const reads: number[] = [];
  for (let i = 0; i < N; i++) reads.push(await time(() => http.query(api.alerts.inBox, { ...box(spot()), now: Date.now(), viewer: 'bench' })));
  stats('Convex HTTP query inBox', reads);

  // Reatividade: um cliente assina a caixa, outro reporta dentro dela; mede até o assinante receber.
  const sub = new ConvexClient(CONVEX_URL);
  const writer = new ConvexClient(CONVEX_URL);
  const center = { lat: -23.55, lon: -46.63 };
  const args = { ...box(center), now: Date.now(), viewer: 'sub' };
  let waiting: { id: string | null; resolve: () => void } | null = null;
  let seen = new Set<string>();
  const first = new Promise<void>((resolve) => {
    sub.onUpdate(api.alerts.inBox, args, (rows: { id: string }[]) => {
      const ids = new Set(rows.map((r) => r.id));
      if (waiting && waiting.id && ids.has(waiting.id) && !seen.has(waiting.id)) waiting.resolve();
      seen = ids;
      resolve();
    });
  });
  await first;
  const push: number[] = [];
  for (let i = 0; i < REACTIVE; i++) {
    const t0 = performance.now();
    let resolveFn!: () => void;
    const got = new Promise<void>((r) => (resolveFn = r));
    waiting = { id: null, resolve: resolveFn };
    const p = { lat: center.lat + rand(-0.04, 0.04), lon: center.lon + rand(-0.04, 0.04) };
    const created = (await writer.mutation(api.alerts.report, { userId: `w-${i}`, type: 'accident', ...p })) as { id: string };
    waiting.id = created.id;
    if (seen.has(created.id)) resolveFn();
    await got;
    push.push(performance.now() - t0);
  }
  stats('Convex reativo (mutation→assinante)', push);
  await sub.close();
  await writer.close();
}

async function benchFastify() {
  const token = randomBytes(32).toString('base64url');
  const reg = await fetch(`${API_URL}/auth/device`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!reg.ok) throw new Error(`registro falhou: ${reg.status}`);
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const post = (body: object) => fetch(`${API_URL}/alerts`, { method: 'POST', headers, body: JSON.stringify(body) }).then((r) => r.json());
  for (let i = 0; i < SEED; i++) await post({ type: 'hazard', ...spot() });
  const writes: number[] = [];
  for (let i = 0; i < N; i++) writes.push(await time(() => post({ type: 'traffic', ...spot() })));
  stats('Fastify POST /alerts', writes);
  const reads: number[] = [];
  for (let i = 0; i < N; i++) {
    const q = new URLSearchParams(Object.entries(box(spot())).map(([k, v]) => [k, String(v)]));
    reads.push(await time(() => fetch(`${API_URL}/alerts?${q}`, { headers }).then((r) => r.json())));
  }
  stats('Fastify GET /alerts', reads);
}

const which = process.argv[2] ?? 'all';
if (which !== 'fastify') await benchConvex();
if (which !== 'convex') await benchFastify();
