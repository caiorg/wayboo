import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ADMIN_RATE } from '../src/admin/routes';
import { ensureActivationCode } from '../src/admin/store';
import { base32Decode, base32Encode, hotp, matchTotp, totpStep } from '../src/admin/totp';
import { buildApp } from '../src/app';
import { db, exportUserData, type UserDataExport } from '../src/db';
import { client, makeRoute, type User } from './helpers';

const ROUTE = makeRoute();
const logs: string[] = [];
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp({
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
});
afterAll(() => app.close());

const { register, call } = client(() => app, ROUTE);

describe('TOTP (RFC 6238)', () => {
  // Vetores do apêndice B da RFC 6238, SHA-1, 8 dígitos.
  const rfc = Buffer.from('12345678901234567890');
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1234567890, '89005924'],
    [20000000000, '65353130'],
  ])('em %i s gera %s', (t, code) => {
    expect(hotp(rfc, totpStep(t * 1000), 8)).toBe(code);
  });

  it('base32 ida e volta', () => {
    const secret = base32Encode(rfc);
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).equals(rfc)).toBe(true);
  });

  it('aceita um passo de tolerância para cada lado e recusa passo já usado', () => {
    const secret = base32Encode(rfc);
    const now = 1_000_000_000_000;
    const step = totpStep(now);
    const at = (d: number) => hotp(rfc, step + d);
    expect(matchTotp(secret, at(0), now, 0)).toBe(step);
    expect(matchTotp(secret, at(-1), now, 0)).toBe(step - 1);
    expect(matchTotp(secret, at(1), now, 0)).toBe(step + 1);
    expect(matchTotp(secret, at(-2), now, 0)).toBeNull();
    expect(matchTotp(secret, at(2), now, 0)).toBeNull();
    // Passo igual ou anterior ao último usado não vale.
    expect(matchTotp(secret, at(0), now, step)).toBeNull();
    expect(matchTotp(secret, at(-1), now, step)).toBeNull();
    expect(matchTotp(secret, at(1), now, step)).toBe(step + 1);
    expect(matchTotp(secret, '12345', now, 0)).toBeNull();
    expect(matchTotp(secret, 'abcdef', now, 0)).toBeNull();
  });
});

/** Código do autenticador agora. Avança o relógio um passo antes, para não repetir o código da chamada anterior. */
function totpNow(secret: string): string {
  vi.setSystemTime(Date.now() + 30_000);
  return hotp(base32Decode(secret), totpStep(Date.now()));
}

describe('LIVE_TRAFFIC_MIN_USERS', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  // Os limites da env são os do ajuste: acima do teto, a API não sobe, em vez de reduzir o mínimo em silêncio.
  it.each(['1', '101'])('recusa %s ao subir', async (v) => {
    vi.stubEnv('LIVE_TRAFFIC_MIN_USERS', v);
    vi.resetModules();
    await expect(import('../src/config')).rejects.toThrow(/LIVE_TRAFFIC_MIN_USERS/);
  });
  it('aceita 100', async () => {
    vi.stubEnv('LIVE_TRAFFIC_MIN_USERS', '100');
    vi.resetModules();
    expect((await import('../src/config')).config.liveTrafficMinUsers).toBe(100);
  });
});

describe('área de desenvolvedor', () => {
  let dev: User;
  let secret: string;
  let code: string;
  const other = {} as { user: User };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    dev = await register();
    other.user = await register();
  });
  afterAll(() => vi.useRealTimers());

  it('sem desenvolvedor, gera um código de uso único que cada subida troca', async () => {
    const first = ensureActivationCode()!;
    expect(first).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    code = ensureActivationCode()!;
    expect(code).not.toBe(first);
    // Só o hash fica no banco.
    expect(JSON.stringify(db.prepare('SELECT * FROM activation_code').all())).not.toContain(code.replace(/-/g, ''));
    const me = await call<{ developer: boolean; activationPending: boolean }>(dev, 'GET', '/admin/me');
    expect(me.body).toMatchObject({ developer: false, activationPending: true });
  });

  it('sem o papel, os endpoints de admin respondem 403', async () => {
    for (const [method, url, payload] of [
      ['GET', '/admin/settings'],
      ['PUT', '/admin/settings/liveTrafficMinUsers', { value: 2, totp: '123456' }],
      ['GET', '/admin/log'],
      ['GET', '/admin/developers'],
      ['PUT', `/admin/developers/${dev.userId}`, { developer: true, totp: '123456' }],
      ['POST', '/admin/totp/setup'],
    ] as const) {
      expect((await call(dev, method, url, payload)).status, url).toBe(403);
    }
    expect((await app.inject({ method: 'GET', url: '/admin/me' })).statusCode).toBe(401);
  });

  it('código errado é recusado; o certo vira papel e não vale uma segunda vez', async () => {
    expect((await call(dev, 'POST', '/admin/activate', { code: 'AAAA-BBBB-CCCC-DDDD' })).status).toBe(403);
    // Aceita o código como veio do log, em minúsculas e sem hífens.
    const ok = await call<{ secret: string; otpauthUrl: string }>(dev, 'POST', '/admin/activate', { code: code.toLowerCase().replace(/-/g, '') });
    expect(ok.status).toBe(200);
    secret = ok.body.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(ok.body.otpauthUrl).toContain(`secret=${secret}`);
    expect(ok.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/Wayboo%3A/);
    expect((await call(other.user, 'POST', '/admin/activate', { code })).status).toBe(403);
    expect((await call(dev, 'POST', '/admin/activate', { code })).status).toBe(403);
    // Com desenvolvedor, a próxima subida não gera código.
    expect(ensureActivationCode()).toBeNull();
    const me = await call(dev, 'GET', '/admin/me');
    expect(me.body).toMatchObject({ developer: true, totp: false, activationPending: false });
  });

  it('antes de confirmar o autenticador, mudança é recusada', async () => {
    const r = await call<{ error: string }>(dev, 'PUT', '/admin/settings/liveTrafficMinUsers', { value: 4, totp: totpNow(secret) });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/Cadastre o autenticador/);
  });

  it('pode pedir outra semente até confirmar; depois, a semente não sai mais', async () => {
    const again = await call<{ secret: string }>(dev, 'POST', '/admin/totp/setup');
    expect(again.status).toBe(200);
    expect(again.body.secret).not.toBe(secret);
    // A semente antiga deixou de valer.
    expect((await call(dev, 'POST', '/admin/totp/confirm', { totp: totpNow(secret) })).status).toBe(403);
    secret = again.body.secret;
    expect((await call(dev, 'POST', '/admin/totp/confirm', { totp: totpNow(secret) })).status).toBe(200);
    expect((await call(dev, 'POST', '/admin/totp/setup')).status).toBe(409);
    expect((await call(dev, 'POST', '/admin/totp/confirm', { totp: totpNow(secret) })).status).toBe(409);
    expect((await call(dev, 'GET', '/admin/me')).body).toMatchObject({ totp: true });
  });

  it('mostra os ajustes com valor efetivo, padrão e limites', async () => {
    const r = await call<{ settings: { key: string; value: number; default: number; min: number; max: number; overridden: boolean }[] }>(
      dev,
      'GET',
      '/admin/settings',
    );
    expect(r.body.settings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'liveTrafficMinUsers', value: 3, default: 3, min: 2, overridden: false, env: 'LIVE_TRAFFIC_MIN_USERS' }),
        expect.objectContaining({ key: 'liveWindowMin', value: 15, default: 15, min: 5, max: 15 }),
      ]),
    );
  });

  it('sem TOTP válido, a mudança é recusada; o mesmo código não vale duas vezes', async () => {
    const url = '/admin/settings/liveTrafficMinUsers';
    expect((await call(dev, 'PUT', url, { value: 4 })).status).toBe(403);
    expect((await call(dev, 'PUT', url, { value: 4, totp: '000000' })).status).toBe(403);
    const totp = totpNow(secret);
    expect((await call(dev, 'PUT', url, { value: 4, totp })).status).toBe(200);
    expect((await call(dev, 'PUT', url, { value: 5, totp })).status).toBe(403);
    expect((await call<{ settings: { key: string; value: number }[] }>(dev, 'GET', '/admin/settings')).body.settings[0]).toMatchObject({ value: 4 });
  });

  it('recusa valor abaixo do piso, acima do teto ou não inteiro, sem gastar o código', async () => {
    const totp = totpNow(secret);
    for (const [key, value] of [
      ['liveTrafficMinUsers', 1],
      ['liveTrafficMinUsers', 0],
      ['liveTrafficMinUsers', 2.5],
      ['liveWindowMin', 4],
      ['liveWindowMin', 16],
    ] as const) {
      const r = await call<{ error: string }>(dev, 'PUT', `/admin/settings/${key}`, { value, totp });
      expect(r.status, `${key}=${value}`).toBe(400);
      expect(r.body.error).toMatch(/fora dos limites/);
    }
    expect((await call(dev, 'PUT', '/admin/settings/naoExiste', { value: 1, totp })).status).toBe(404);
    // O código não foi gasto pelas recusas acima.
    expect((await call(dev, 'PUT', '/admin/settings/liveWindowMin', { value: 10, totp })).status).toBe(200);
  });

  it('volta ao padrão com valor nulo', async () => {
    const r = await call<{ setting: { value: number; overridden: boolean } }>(dev, 'PUT', '/admin/settings/liveWindowMin', {
      value: null,
      totp: totpNow(secret),
    });
    expect(r.body.setting).toMatchObject({ value: 15, overridden: false });
  });

  it('dá e tira o papel de outra conta, com TOTP', async () => {
    // Zera o limite de códigos errados, que os testes anteriores gastaram em parte.
    vi.setSystemTime(Date.now() + ADMIN_RATE.totpWindowMs);
    const url = `/admin/developers/${other.user.userId}`;
    expect((await call(dev, 'PUT', url, { developer: true, totp: '000000' })).status).toBe(403);
    expect((await call(dev, 'PUT', `/admin/developers/${crypto.randomUUID()}`, { developer: true, totp: totpNow(secret) })).status).toBe(404);
    expect((await call(dev, 'PUT', url, { developer: true, totp: totpNow(secret) })).status).toBe(200);
    expect((await call(other.user, 'GET', '/admin/me')).body).toMatchObject({ developer: true, totp: false });
    const list = await call<{ developers: { userId: string; grantedBy: string | null }[] }>(other.user, 'GET', '/admin/developers');
    expect(list.body.developers).toEqual([
      expect.objectContaining({ userId: dev.userId, grantedBy: null }),
      expect.objectContaining({ userId: other.user.userId, grantedBy: dev.userId }),
    ]);
    // Quem recebeu o papel ainda não tem autenticador: não muda nada.
    expect((await call(other.user, 'PUT', `/admin/developers/${dev.userId}`, { developer: false, totp: '123456' })).status).toBe(403);
    expect((await call(dev, 'PUT', url, { developer: false, totp: totpNow(secret) })).status).toBe(200);
    expect((await call(other.user, 'GET', '/admin/settings')).status).toBe(403);
  });

  it('não tira o papel do último desenvolvedor', async () => {
    const r = await call(dev, 'PUT', `/admin/developers/${dev.userId}`, { developer: false, totp: totpNow(secret) });
    expect(r.status).toBe(409);
  });

  it('o registro mostra cada mudança, da mais recente à mais antiga', async () => {
    const r = await call<{ entries: { action: string; target: string; actor: string; oldValue: string | null; newValue: string | null }[] }>(
      dev,
      'GET',
      '/admin/log',
    );
    expect(r.body.entries.map((e) => [e.action, e.target, e.oldValue, e.newValue])).toEqual([
      ['role.revoke', other.user.userId, 'developer', null],
      ['role.grant', other.user.userId, null, 'developer'],
      ['setting.reset', 'liveWindowMin', '10', '15'],
      ['setting.set', 'liveWindowMin', '15', '10'],
      ['setting.set', 'liveTrafficMinUsers', '3', '4'],
      ['role.activate', dev.userId, null, 'developer'],
    ]);
    expect(r.body.entries.every((e) => e.actor === dev.userId)).toBe(true);
    const page = await call<{ entries: { id: number }[] }>(dev, 'GET', '/admin/log?limit=2');
    expect(page.body.entries).toHaveLength(2);
    const next = await call<{ entries: { id: number }[] }>(dev, 'GET', `/admin/log?limit=2&before=${page.body.entries[1]!.id}`);
    expect(next.body.entries[0]!.id).toBeLessThan(page.body.entries[1]!.id);
  });

  it('exportar não leva a semente do TOTP; apagar a conta tira o papel e anonimiza o registro', async () => {
    const exported = await call<UserDataExport>(dev, 'GET', '/me/export');
    expect(exported.body.tables.developers).toEqual([expect.objectContaining({ user_id: dev.userId })]);
    expect(JSON.stringify(exported.body)).not.toContain(secret);
    expect(exported.body.tables.admin_log!.length).toBeGreaterThan(0);

    const throwaway = await register();
    db.prepare("INSERT INTO developers (user_id, created_at, totp_secret) VALUES (?, 0, 'X')").run(throwaway.userId);
    db.prepare("INSERT INTO admin_log (at, actor, action, target) VALUES (0, ?, 'role.grant', ?)").run(dev.userId, throwaway.userId);
    expect((await call(throwaway, 'DELETE', '/me')).status).toBe(200);
    expect(db.prepare('SELECT 1 FROM developers WHERE user_id = ?').get(throwaway.userId)).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM admin_log WHERE target = ? OR actor = ?').get(throwaway.userId, throwaway.userId)).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM admin_log WHERE target = '*' AND actor = ?").get(dev.userId)).toBeDefined();
    expect(exportUserData(throwaway.userId).tables.admin_log).toEqual([]);

    // Quem recebeu o papel de uma conta apagada continua desenvolvedor, sem o id dela.
    const grantor = await register();
    const grantee = await register();
    db.prepare('INSERT INTO developers (user_id, created_at) VALUES (?, 0)').run(grantor.userId);
    db.prepare('INSERT INTO developers (user_id, created_at, granted_by) VALUES (?, 0, ?)').run(grantee.userId, grantor.userId);
    expect((await call(grantor, 'DELETE', '/me')).status).toBe(200);
    expect(db.prepare('SELECT granted_by FROM developers WHERE user_id = ?').get(grantee.userId)).toEqual({ granted_by: '*' });
    expect(db.prepare('SELECT 1 FROM developers WHERE granted_by = ?').get(grantor.userId)).toBeUndefined();
    db.prepare('DELETE FROM developers WHERE user_id = ?').run(grantee.userId);
  });

  it('códigos TOTP errados demais bloqueiam o usuário por um tempo, mesmo com o código certo', async () => {
    vi.setSystemTime(Date.now() + ADMIN_RATE.totpWindowMs);
    const url = '/admin/settings/liveTrafficMinUsers';
    for (let i = 0; i < ADMIN_RATE.totpFailures; i++) expect((await call(dev, 'PUT', url, { value: 3, totp: '000000' })).status).toBe(403);
    const blocked = await call(dev, 'PUT', url, { value: 3, totp: totpNow(secret) });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    vi.setSystemTime(Date.now() + ADMIN_RATE.totpWindowMs);
    expect((await call(dev, 'PUT', url, { value: 3, totp: totpNow(secret) })).status).toBe(200);
  });

  it('limita as tentativas de ativação por IP', async () => {
    const user = await register();
    const attempt = (remoteAddress: string) =>
      app.inject({
        method: 'POST',
        url: '/admin/activate',
        remoteAddress,
        headers: { authorization: `Bearer ${user.token}` },
        payload: { code: 'AAAA-BBBB-CCCC-DDDD' },
      });
    for (let i = 0; i < ADMIN_RATE.activatePerIp; i++) expect((await attempt('192.0.2.7')).statusCode).toBe(403);
    expect((await attempt('192.0.2.7')).statusCode).toBe(429);
    expect((await attempt('192.0.2.8')).statusCode).toBe(403);
  });

  it('limita as chamadas a /admin por usuário', async () => {
    const user = await register();
    let last = 0;
    for (let i = 0; i <= ADMIN_RATE.perUser; i++) last = (await call(user, 'GET', '/admin/me')).status;
    expect(last).toBe(429);
  });

  it('nenhum código nem semente aparece no log ou nas respostas de erro', async () => {
    const bad = await call<object>(dev, 'POST', '/admin/activate', { code: 'SEGREDO-NO-ERRO-XYZ' });
    expect(JSON.stringify(bad.body)).not.toContain('SEGREDO');
    const out = logs.join('');
    expect(out.length).toBeGreaterThan(0);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(code);
    expect(out).not.toContain(code.replace(/-/g, ''));
    expect(out).not.toContain('SEGREDO');
  });
});
