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
/** Prazo de cada rodada da assinatura, da chamada da mutation até a entrega. */
const DEADLINE_MS = 5_000;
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
  // `seen` é o estado mais recente que o assinante recebeu. `arrivedAt` guarda quando cada id chegou nele.
  let seen = new Set<string>();
  const arrivedAt = new Map<string, number>();
  let onRows: (() => void) | null = null;
  const first = new Promise<void>((resolve) => {
    sub.onUpdate(api.alerts.inBox, args, (rows: { id: string }[]) => {
      const now = performance.now();
      seen = new Set(rows.map((r) => r.id));
      for (const id of seen) if (!arrivedAt.has(id)) arrivedAt.set(id, now);
      onRows?.();
      resolve();
    });
  });
  await first;
  const push: number[] = [];
  let skipped = 0;
  while (push.length < REACTIVE) {
    const before = seen;
    const t0 = performance.now();
    // O prazo conta desde `t0` e cobre a mutation: o ConvexClient reenvia a mutation ao reconectar em vez de
    // rejeitar, então sem o prazo uma queda de conexão travaria o benchmark.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`rodada sem entrega em ${DEADLINE_MS / 1000} s (caixa com mais de 500 alertas?)`)), DEADLINE_MS);
    });
    try {
      const p = { lat: center.lat + rand(-0.04, 0.04), lon: center.lon + rand(-0.04, 0.04) };
      const report = writer.mutation(api.alerts.report, { userId: `w-${push.length}-${skipped}`, type: 'accident', ...p }) as Promise<{ id: string }>;
      const { id } = await Promise.race([report, deadline]);
      // Confirmou um alerta que já existia: não há entrega nova para medir.
      if (before.has(id)) {
        skipped++;
        continue;
      }
      // A entrega pode ter chegado antes de a mutation responder; nesse caso `arrivedAt` já tem o id.
      if (!arrivedAt.has(id)) await Promise.race([new Promise<void>((r) => (onRows = () => arrivedAt.has(id) && r())), deadline]);
      push.push(arrivedAt.get(id)! - t0);
    } finally {
      clearTimeout(timer);
      onRows = null;
    }
  }
  if (skipped) console.log(`  ${skipped} rodadas descartadas: o report confirmou um alerta existente`);
  stats('Convex reativo (mutation→assinante)', push);
  await sub.close();
  await writer.close();
}

async function benchFastify() {
  const token = randomBytes(32).toString('base64url');
  const reg = await fetch(`${API_URL}/auth/device`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!reg.ok) throw new Error(`registro falhou: ${reg.status}`);
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
  const ok = async (r: Response) => {
    if (!r.ok) throw new Error(`${r.url}: HTTP ${r.status}`);
    return r.json();
  };
  const post = (body: object) => fetch(`${API_URL}/alerts`, { method: 'POST', headers, body: JSON.stringify(body) }).then(ok);
  for (let i = 0; i < SEED; i++) await post({ type: 'hazard', ...spot() });
  const writes: number[] = [];
  for (let i = 0; i < N; i++) writes.push(await time(() => post({ type: 'traffic', ...spot() })));
  stats('Fastify POST /alerts', writes);
  const reads: number[] = [];
  for (let i = 0; i < N; i++) {
    const q = new URLSearchParams(Object.entries(box(spot())).map(([k, v]) => [k, String(v)]));
    reads.push(await time(() => fetch(`${API_URL}/alerts?${q}`, { headers }).then(ok)));
  }
  stats('Fastify GET /alerts', reads);
}

const which = process.argv[2] ?? 'all';
if (which !== 'fastify') await benchConvex();
if (which !== 'convex') await benchFastify();
