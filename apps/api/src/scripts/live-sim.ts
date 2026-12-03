import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { LIVE_WINDOW_MS, LatLonSchema, simulateDrive, type LatLon, type PlanResponse, type Route, type TraceSample } from '@wayboo/core';

/**
 * Motoristas sintéticos para o trânsito ao vivo, usados por `simulate-live.ts`. Só falam HTTP com a API, como o app:
 * não abrem o banco, então servem para um servidor remoto.
 */

/** Intervalo entre fixes de GPS da volta simulada. */
export const SAMPLE_STEP_S = 2;
/** Ruído de posição dos fixes, em metros. */
const JITTER_M = 3;
/** A primeira volta começa no passado, até este tanto antes de agora, para a camada aparecer já no primeiro envio. */
export const BACKFILL_MAX_MS = LIVE_WINDOW_MS - 60_000;

export function parseLatLon(s: string, name: string): LatLon {
  const parts = s.split(',').map((p) => p.trim());
  const r = parts.length === 2 && parts.every((p) => p !== '') ? LatLonSchema.safeParse({ lat: Number(parts[0]), lon: Number(parts[1]) }) : null;
  if (!r?.success) throw new Error(`${name} inválido: use lat,lon (ex.: -23.5614,-46.6559)`);
  return r.data;
}

/**
 * Junta `--from -23.5,-46.6` em `--from=-23.5,-46.6`: o `parseArgs` do Node toma um valor que começa com `-` por outra
 * opção, e as latitudes do Brasil são negativas.
 */
export function joinCoordArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const next = args[i + 1];
    if ((a === '--from' || a === '--to') && next !== undefined && /^-?\d/.test(next)) {
      out.push(`${a}=${next}`);
      i++;
    } else out.push(a);
  }
  return out;
}

/** Gerador determinístico (LCG), para as voltas variarem entre motoristas e repetirem entre execuções. */
export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Uma volta pelo trecho a `slowdown` vezes o tempo do roteador, com ±10% por trecho, começando em `startAt`. */
export function lapSamples(route: Route, slowdown: number, startAt: number, random: () => number): TraceSample[] {
  const durations = route.segments.map((s) => s.baseDurationS * slowdown * (0.9 + random() * 0.2));
  return [...simulateDrive(route, durations, startAt, SAMPLE_STEP_S, JITTER_M, random)];
}

/** Início da primeira volta: termina agora se couber na janela do ao vivo; senão, começa `BACKFILL_MAX_MS` antes. */
export const firstLapStart = (lapMs: number, now: number) => now - Math.min(lapMs, BACKFILL_MAX_MS);

/** Separa as amostras com `t <= now`, que o app já teria enviado, das que ainda estão no futuro. */
export function takeDue(queue: TraceSample[], now: number): { due: TraceSample[]; rest: TraceSample[] } {
  const i = queue.findIndex((s) => s.t > now);
  return i === -1 ? { due: queue, rest: [] } : { due: queue.slice(0, i), rest: queue.slice(i) };
}

const SimUserSchema = z.object({ userId: z.string().min(1), token: z.string().min(1) });
export type SimUser = z.infer<typeof SimUserSchema>;

/** Arquivo de `--state`: a API e os tokens dos usuários criados, para o `--cleanup`. */
export const StateSchema = z.object({ api: z.url(), users: z.array(SimUserSchema) });
export type SimState = z.infer<typeof StateSchema>;

const SimOptionsSchema = z.object({
  api: z.url({ protocol: /^https?$/ }),
  from: z.string().transform((v, ctx) => coord(v, ctx)),
  to: z.string().transform((v, ctx) => coord(v, ctx)),
  // A API nunca publica um trecho com um só usuário (`LIVE_TRAFFIC_MIN_USERS` vai de 2 para cima).
  users: z.coerce.number<string>().int().min(2),
  minutes: z.coerce.number<string>().positive(),
  // Com 1 ou menos, o trecho não aparece lento.
  slowdown: z.coerce.number<string>().gt(1),
  tz: z.string().min(1).max(64),
});
export type SimOptions = z.output<typeof SimOptionsSchema>;

function coord(v: string, ctx: z.RefinementCtx): LatLon {
  try {
    return parseLatLon(v, 'coordenada');
  } catch {
    ctx.addIssue({ code: 'custom', message: 'use lat,lon' });
    return z.NEVER;
  }
}

/** Valida as opções do `parseArgs`. O erro cita cada opção inválida, como `--users`. */
export function parseSimOptions(raw: Record<string, unknown>): SimOptions {
  const r = SimOptionsSchema.safeParse(raw);
  if (r.success) return r.data;
  const names = [...new Set(r.error.issues.map((i) => `--${String(i.path[0])}`))];
  throw new Error(`Opção ausente ou inválida: ${names.join(', ')}. Uso: --api <url> --from lat,lon --to lat,lon [--users 2+] [--slowdown >1]`);
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Api = <T>(token: string | null, method: Method, path: string, body?: object) => Promise<T>;

export function apiClient(baseUrl: string, fetchImpl: typeof fetch = fetch): Api {
  const base = baseUrl.replace(/\/+$/, '');
  return async <T>(token: string | null, method: Method, path: string, body?: object) => {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-type'] = 'application/json';
    const res = await fetchImpl(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) throw new ApiError(res.status, `${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  };
}

/** Registra um aparelho novo, como o app no primeiro uso. Guarde o token antes de outra chamada, para o cleanup alcançá-lo. */
export async function registerUser(api: Api): Promise<SimUser> {
  const token = randomBytes(32).toString('base64url');
  const { userId } = await api<{ userId: string }>(null, 'POST', '/auth/device', { token });
  return { userId, token };
}

/** Liga o opt-in do trânsito ao vivo. */
export async function enableOptIn(api: Api, user: SimUser): Promise<void> {
  await api(user.token, 'PUT', '/privacy', { shareCrowd: true });
}

const segKeys = (r: Route) => r.segments.map((s) => s.key).join('|');

export interface DriverOptions {
  from: LatLon;
  to: LatLon;
  timeZone: string;
  slowdown: number;
  random: () => number;
}

/**
 * Um motorista que percorre o trecho em voltas, lento, e envia as amostras de cada volta conforme o relógio avança.
 * Cada volta é uma viagem nova que nunca é encerrada: encerrar somaria a duração ao agregado (`stats` do usuário `*`),
 * que não guarda quem contribuiu e por isso não sai com `--cleanup`.
 */
export class SimDriver {
  private queue: TraceSample[] = [];
  private tripId: string | null = null;
  private laps = 0;

  private constructor(
    private readonly api: Api,
    readonly user: SimUser,
    private readonly planId: string,
    private readonly routeIndex: number,
    readonly route: Route,
    private readonly opts: DriverOptions,
  ) {}

  /**
   * Planeja o trecho com o usuário e escolhe a rota com os mesmos trechos de `reference`, para todos os motoristas
   * somarem nos mesmos trechos. Sem `reference`, usa a primeira rota.
   */
  static async create(api: Api, user: SimUser, opts: DriverOptions, reference?: Route): Promise<SimDriver> {
    const plan = await api<PlanResponse>(user.token, 'POST', '/plan', { origin: opts.from, destination: opts.to, timeZone: opts.timeZone });
    const index = reference ? plan.routes.findIndex((r) => segKeys(r.route) === segKeys(reference)) : 0;
    const chosen = plan.routes[index];
    if (!chosen) throw new Error('O roteador devolveu rotas diferentes entre os motoristas; rode de novo.');
    return new SimDriver(api, user, plan.planId, index, chosen.route, opts);
  }

  /** Envia as amostras com `t <= now`. Sem amostras na fila, começa uma volta nova. Devolve quantas enviou. */
  async tick(now: number): Promise<number> {
    if (!this.queue.length) await this.startLap(now);
    const { due, rest } = takeDue(this.queue, now);
    this.queue = rest;
    if (!due.length) return 0;
    await this.api(this.user.token, 'POST', `/trips/${this.tripId}/samples`, { samples: due });
    return due.length;
  }

  private async startLap(now: number): Promise<void> {
    const { tripId } = await this.api<{ tripId: string }>(this.user.token, 'POST', '/trips', {
      planId: this.planId,
      routeIndex: this.routeIndex,
      timeZone: this.opts.timeZone,
      t: now,
    });
    const rel = lapSamples(this.route, this.opts.slowdown, 0, this.opts.random);
    const start = this.laps === 0 ? firstLapStart(rel.at(-1)!.t, now) : now;
    this.queue = rel.map((s) => ({ ...s, t: s.t + start }));
    this.tripId = tripId;
    this.laps++;
  }
}

/**
 * Apaga tudo o que os usuários sintéticos gravaram, com `DELETE /me`, o mesmo caminho do app.
 * Um token que já não vale (401) conta como apagado. Devolve os ids que falharam por outro motivo.
 */
export async function cleanupUsers(api: Api, users: SimUser[]): Promise<string[]> {
  const failed: string[] = [];
  for (const u of users) {
    try {
      await api(u.token, 'DELETE', '/me');
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) failed.push(u.userId);
    }
  }
  return failed;
}
