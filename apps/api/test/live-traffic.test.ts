import { simulateDrive, type PlanResponse } from '@wayboo/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { briefPlan, heuristicBrief, withoutStaleLive } from '../src/ai/planner';
import type { LlmProvider } from '../src/ai/providers';
import { writeSetting } from '../src/admin/settings';
import { buildApp } from '../src/app';
import { db, purgeExpiredTraces } from '../src/db';
import { client, makeRoute, TZ, type User } from './helpers';

const ROUTE = makeRoute();
const MIN = 60_000;

vi.mock('../src/providers/routing', () => ({ valhalla: { name: 'test', route: async () => [structuredClone(ROUTE)] } }));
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
  db.exec('DELETE FROM live_obs; DELETE FROM server_settings');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 24, 15, 0));
});
afterEach(() => vi.useRealTimers());

const { register, call, plan } = client(() => app, ROUTE);

/** Usuário que está dirigindo agora a `factor` vezes o tempo do roteador. Envia o rastro sem encerrar a viagem. */
async function driving(shareCrowd: boolean, factor = 2): Promise<User & { resend: () => Promise<void> }> {
  const user = await register();
  if (shareCrowd) await call(user, 'PUT', '/privacy', { shareCrowd: true });
  const p = await plan(user);
  const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: p.planId, routeIndex: 0, timeZone: TZ });
  const r = p.routes[0]!.route;
  const durations = r.segments.map((s) => s.baseDurationS * factor);
  // O rastro inteiro chega num envio logo após a partida: o relógio do aparelho fica ~12 min à frente do servidor,
  // e a API mede a idade de cada trecho pela distância até a última amostra.
  const samples = [...simulateDrive(r, durations, Date.now() + 1000, 2)];
  const send = async () => expect((await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples })).status).toBe(200);
  await send();
  return { ...user, resend: send };
}

const etaOf = (p: PlanResponse) => p.routes[0]!.eta;
const liveRows = (userId?: string) =>
  (userId
    ? db.prepare('SELECT * FROM live_obs WHERE user_id = ?').all(userId)
    : db.prepare('SELECT * FROM live_obs').all()) as { seg: string; user_id: string; t: number; x: number }[];

describe('trânsito ao vivo', () => {
  it('com 3 usuários com opt-in, o ETA de outro usuário reflete a lentidão no próximo pedido', async () => {
    const observer = await register();
    const first = await plan(observer);
    const before = etaOf(first);
    expect(before.durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
    expect(first.learningLevel).toBe('nenhum');

    for (let i = 0; i < 3; i++) await driving(true);
    vi.setSystemTime(Date.now() + 15_000);
    const second = await plan(observer);
    const after = etaOf(second);
    // Com ao vivo, o app não pode dizer que falta dado de trânsito.
    expect(after.liveShare).toBeGreaterThan(0);
    expect(second.learningLevel).not.toBe('nenhum');
    expect(after.durationS).toBeGreaterThan(before.durationS * 1.25);
    expect(after.factors.find((f) => f.kind === 'live')?.deltaS).toBeGreaterThan(0);
  });

  it('com o ao vivo publicado, a rota traz o trecho lento de agora para o mapa', async () => {
    for (let i = 0; i < 3; i++) await driving(true);
    vi.setSystemTime(Date.now() + 15_000);
    const p = await plan(await register());
    const spots = p.routes[0]!.slowSpots;
    expect(spots.length).toBeGreaterThan(0);
    for (const s of spots) {
      expect(s).toMatchObject({ live: true, when: 'Agora', observations: 3 });
      expect(s.factor).toBeCloseTo(2, 0);
      expect(s.path!.length).toBeGreaterThanOrEqual(2);
    }
    expect(heuristicBrief(p, TZ).warnings).toContain(`Lentidão agora, ${spots[0]!.factor.toFixed(1)}x o normal`);
    // Brief pedido depois da janela do ao vivo: a lentidão de agora sai do plano salvo.
    expect(withoutStaleLive(p, p.createdAt + 15 * MIN, TZ)).toBe(p);
    expect(withoutStaleLive(p, p.createdAt + 16 * MIN, TZ).routes[0]!.slowSpots).toEqual([]);
  });

  it('brief pedido depois da janela não apresenta o fator live como trânsito de agora', async () => {
    for (let i = 0; i < 3; i++) await driving(true);
    vi.setSystemTime(Date.now() + 15_000);
    const p = await plan(await register());
    const prompts: string[] = [];
    const ai: LlmProvider = {
      name: 'teste',
      model: 'teste',
      generateObject: async ({ prompt }) => {
        prompts.push(prompt);
        return { recommendedIndex: 0, headline: 'h', explanation: 'e', warnings: [], departureAdvice: null } as never;
      },
    };
    const factorsSent = async (offsetMin: number) => {
      vi.setSystemTime(p.createdAt + offsetMin * MIN);
      await briefPlan(p, TZ, [], () => {}, ai);
      return (JSON.parse(prompts.at(-1)!) as { rotas: { fatores: string[] }[] }).rotas[0]!.fatores;
    };

    expect((await factorsSent(14)).some((f) => f.startsWith('Trânsito agora mais lento que o normal'))).toBe(true);
    const late = await factorsSent(16);
    const at = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(p.createdAt));
    expect(late.join(' ')).not.toMatch(/agora/i);
    // O ajuste continua no ETA salvo: o rótulo muda, o delta não.
    const live = p.routes[0]!.eta.factors.find((f) => f.kind === 'live')!;
    expect(late).toContain(`Trânsito medido às ${at} mais lento que o normal: ${Math.round(live.deltaS / 60)} min`);
  });

  it('sem o ao vivo publicado, a rota não traz trecho lento de agora', async () => {
    await driving(true);
    await driving(true);
    const p = await plan(await register());
    expect(p.routes[0]!.slowSpots).toEqual([]);
  });

  it('quem consulta não conta para o mínimo', async () => {
    const drivers = [await driving(true), await driving(true), await driving(true)];
    expect(etaOf(await plan(drivers[0]!)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
  });

  it('com só 2 usuários no trecho, o valor não é publicado', async () => {
    await driving(true);
    await driving(true);
    expect(liveRows().length).toBeGreaterThan(0);
    const observer = await register();
    expect(etaOf(await plan(observer)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
  });

  it('mínimo ajustado na área de desenvolvedor vale no próximo pedido, sem reiniciar', async () => {
    await driving(true);
    await driving(true);
    const observer = await register();
    expect(etaOf(await plan(observer)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
    writeSetting('liveTrafficMinUsers', 2);
    expect(etaOf(await plan(observer)).liveShare).toBeGreaterThan(0);
    writeSetting('liveTrafficMinUsers', null);
    expect(etaOf(await plan(observer)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
  });

  it('valor abaixo do piso posto direto no banco não é usado', async () => {
    await driving(true);
    db.prepare("INSERT INTO server_settings (key, value, updated_at) VALUES ('liveTrafficMinUsers', 1, 0)").run();
    expect(etaOf(await plan(await register())).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
  });

  it('janela menor descarta as medidas mais antigas que ela', async () => {
    for (let i = 0; i < 3; i++) await driving(true);
    vi.setSystemTime(Date.now() + 15_000);
    const observer = await register();
    expect(etaOf(await plan(observer)).liveShare).toBeGreaterThan(0);
    vi.setSystemTime(Date.now() + 6 * MIN);
    writeSetting('liveWindowMin', 5);
    expect(etaOf(await plan(observer)).liveShare ?? 0).toBe(0);
    // A leitura também apaga do banco o que saiu da janela.
    expect(liveRows().every((r) => r.t >= Date.now() - 5 * MIN)).toBe(true);
  });

  it('sem opt-in, as amostras não entram no ao vivo', async () => {
    for (let i = 0; i < 3; i++) await driving(false);
    expect(liveRows()).toEqual([]);
    const observer = await register();
    expect(etaOf(await plan(observer)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
  });

  it('guarda uma observação por usuário e trecho, sem o rastro', async () => {
    const user = await driving(true);
    const rows = liveRows(user.userId);
    expect(rows.length).toBeGreaterThan(5);
    expect(new Set(rows.map((r) => r.seg)).size).toBe(rows.length);
    expect(Object.keys(rows[0]!).sort()).toEqual(['seg', 't', 'user_id', 'x']);
    for (const r of rows) {
      expect(r.t).toBeLessThanOrEqual(Date.now());
      expect(r.t).toBeGreaterThanOrEqual(Date.now() - 15 * MIN);
      expect(r.x).toBeCloseTo(Math.log(2), 1);
    }
  });

  it('observações com mais de 15 min deixam de valer e saem do banco', async () => {
    for (let i = 0; i < 3; i++) await driving(true);
    vi.setSystemTime(Date.now() + 16 * MIN);
    const observer = await register();
    expect(etaOf(await plan(observer)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
    expect(liveRows()).toEqual([]);
  });

  it('reenviar um lote antigo não renova as observações', async () => {
    const drivers = [await driving(true), await driving(true), await driving(true)];
    const before = liveRows();
    vi.setSystemTime(Date.now() + 10 * MIN);
    for (const d of drivers) await d.resend();
    expect(liveRows()).toEqual(before);
    vi.setSystemTime(Date.now() + 6 * MIN);
    for (const d of drivers) await d.resend();
    const observer = await register();
    expect(etaOf(await plan(observer)).durationS).toBeCloseTo(ROUTE.baseDurationS, 3);
  });

  it('um lote novo que chega atrasado não renova as medidas já gravadas', async () => {
    const user = await register();
    await call(user, 'PUT', '/privacy', { shareCrowd: true });
    const p = await plan(user);
    const { body: trip } = await call<{ tripId: string }>(user, 'POST', '/trips', { planId: p.planId, routeIndex: 0, timeZone: TZ });
    const r = p.routes[0]!.route;
    const samples = [...simulateDrive(r, r.segments.map((s) => s.baseDurationS * 2), Date.now() + 1000, 2)];
    const half = Math.floor(samples.length / 2);
    const post = async (batch: typeof samples) =>
      expect((await call(user, 'POST', `/trips/${trip.tripId}/samples`, { samples: batch })).status).toBe(200);
    await post(samples.slice(0, half));
    const first = new Map(liveRows(user.userId).map((row) => [row.seg, row.t]));
    expect(first.size).toBeGreaterThan(0);
    // A segunda metade chega 5 min depois do que deveria (aparelho sem rede).
    vi.setSystemTime(Date.now() + samples.at(-1)!.t - samples[half - 1]!.t + 5 * MIN);
    await post(samples.slice(half));
    const after = liveRows(user.userId);
    expect(after.length).toBeGreaterThan(first.size);
    for (const row of after) if (first.has(row.seg)) expect(row.t).toBe(first.get(row.seg));
  });

  it('a rotina de retenção apaga as observações vencidas', async () => {
    await driving(true);
    expect(liveRows().length).toBeGreaterThan(0);
    const r = purgeExpiredTraces(24 * 3_600_000, Date.now() + 16 * MIN);
    expect(r.liveObservations).toBeGreaterThan(0);
    expect(liveRows()).toEqual([]);
  });

  it('revogar o opt-in apaga as observações ao vivo do usuário', async () => {
    const user = await driving(true);
    const other = await driving(true);
    await call(user, 'PUT', '/privacy', { shareCrowd: false });
    expect(liveRows(user.userId)).toEqual([]);
    expect(liveRows(other.userId).length).toBeGreaterThan(0);
  });

  it('se apagar as observações falha, o opt-in continua como estava', async () => {
    const user = await driving(true);
    db.exec(`CREATE TEMP TRIGGER live_obs_block BEFORE DELETE ON live_obs BEGIN SELECT RAISE(ABORT, 'falha'); END`);
    try {
      expect((await call(user, 'PUT', '/privacy', { shareCrowd: false })).status).toBe(500);
    } finally {
      db.exec('DROP TRIGGER live_obs_block');
    }
    expect((await call<{ shareCrowd: boolean }>(user, 'GET', '/privacy')).body.shareCrowd).toBe(true);
    expect(liveRows(user.userId).length).toBeGreaterThan(0);
  });

  it('entra na exportação e sai com DELETE /me', async () => {
    const user = await driving(true);
    const exported = await call<{ tables: Record<string, unknown[]> }>(user, 'GET', '/me/export');
    expect(exported.body.tables.live_obs?.length).toBe(liveRows(user.userId).length);
    expect((await call(user, 'DELETE', '/me')).status).toBe(200);
    expect(liveRows(user.userId)).toEqual([]);
  });
});
