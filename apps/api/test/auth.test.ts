import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, PAIRING_RATE } from '../src/app';
import { db, getShareCrowd, migrateDevices, PAIRING_TTL_MS, setShareCrowd } from '../src/db';

type Device = { userId: string; token: string };

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp({ logger: false });
});
afterAll(() => app.close());

const newToken = () => randomBytes(32).toString('base64url');

/** IP de origem distinto por chamada: os testes não esbarram nos limites por IP de `POST /auth/device` e `POST /auth/pair`. */
let ipSeq = 0;
const nextIp = () => `10.9.${(++ipSeq >> 8) & 255}.${ipSeq & 255}`;

async function register(legacyUserId?: string, token = newToken()): Promise<Device> {
  const res = await app.inject({ method: 'POST', url: '/auth/device', remoteAddress: nextIp(), payload: legacyUserId ? { token, legacyUserId } : { token } });
  expect(res.statusCode).toBe(200);
  return { ...res.json<{ userId: string }>(), token };
}

const privacy = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/privacy', headers });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('autenticação por aparelho', () => {
  it('recusa requisição sem token, com token inventado ou só com x-user-id', async () => {
    const { userId } = await register();
    expect((await privacy({})).statusCode).toBe(401);
    expect((await privacy(bearer('A'.repeat(43)))).statusCode).toBe(401);
    expect((await privacy(bearer('curto'))).statusCode).toBe(401);
    expect((await privacy({ 'x-user-id': userId })).statusCode).toBe(401);
  });

  it('token registrado dá acesso só aos dados do próprio usuário', async () => {
    const a = await register();
    const b = await register();
    expect(a.userId).not.toBe(b.userId);

    const put = await app.inject({ method: 'PUT', url: '/privacy', headers: bearer(a.token), payload: { shareCrowd: true } });
    expect(put.json()).toEqual({ shareCrowd: true });
    expect((await privacy(bearer(b.token))).json()).toEqual({ shareCrowd: false });
  });

  it('guarda só o hash do token', async () => {
    const { token } = await register();
    const all = JSON.stringify(db.prepare('SELECT * FROM devices').all());
    expect(all).not.toContain(token);
  });

  it('adota o UUID anônimo antigo uma única vez', async () => {
    const legacy = randomUUID();
    setShareCrowd(legacy, true);

    const first = await register(legacy);
    expect(first.userId).toBe(legacy);
    expect((await privacy(bearer(first.token))).json()).toEqual({ shareCrowd: true });

    const second = await register(legacy);
    expect(second.userId).not.toBe(legacy);
    expect((await privacy(bearer(second.token))).json()).toEqual({ shareCrowd: false });
  });

  it('não adota de novo o UUID de um usuário apagado', async () => {
    // Aparelho restaurado de backup sem o token, ou registro em curso durante o `DELETE /me`.
    const legacy = randomUUID();
    const first = await register(legacy);
    expect(first.userId).toBe(legacy);
    expect((await app.inject({ method: 'DELETE', url: '/me', headers: bearer(first.token) })).statusCode).toBe(200);

    const again = await register(legacy);
    expect(again.userId).not.toBe(legacy);
    const retryOld = await register(legacy, first.token);
    expect(retryOld.userId).not.toBe(legacy);
  });

  it('repetir o registro com o mesmo token devolve o mesmo usuário', async () => {
    // Resposta perdida: o aparelho reenvia o token que já tinha gravado.
    const legacy = randomUUID();
    const first = await register(legacy);
    const retry = await register(legacy, first.token);
    expect(retry.userId).toBe(legacy);
    expect(db.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ?').get(legacy)).toEqual({ n: 1 });
  });

  it('valida o token e o UUID antigo', async () => {
    const post = (payload: object) => app.inject({ method: 'POST', url: '/auth/device', payload });
    expect((await post({})).statusCode).toBe(400);
    expect((await post({ token: 'curto' })).statusCode).toBe(400);
    expect((await post({ token: newToken(), legacyUserId: 'nao-uuid' })).statusCode).toBe(400);
  });
});

type DeviceInfo = { id: string; createdAt: string; lastSeenAt: string | null; current: boolean };

async function pairingCode(d: Device): Promise<{ code: string; expiresAt: string }> {
  const res = await app.inject({ method: 'POST', url: '/devices/pairing-code', headers: bearer(d.token) });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const pair = (code: string, token = newToken(), currentToken?: string, remoteAddress = nextIp()) =>
  app.inject({ method: 'POST', url: '/auth/pair', remoteAddress, payload: { code, token, ...(currentToken ? { currentToken } : {}) } });

/** Aparelho novo, sem usuário próprio, que entra no usuário de `d` pelo código de pareamento. */
async function addDevice(d: Device): Promise<Device> {
  const token = newToken();
  const res = await pair((await pairingCode(d)).code, token);
  expect(res.statusCode).toBe(200);
  return { ...res.json<{ userId: string }>(), token };
}

const devices = async (d: Device) => {
  const res = await app.inject({ method: 'GET', url: '/devices', headers: bearer(d.token) });
  expect(res.statusCode).toBe(200);
  return res.json<{ devices: DeviceInfo[] }>().devices;
};
const revoke = (d: Device, id: string) => app.inject({ method: 'DELETE', url: `/devices/${id}`, headers: bearer(d.token) });
const logout = (d: Device) => app.inject({ method: 'POST', url: '/auth/logout', headers: bearer(d.token) });
const idOf = async (d: Device) => (await devices(d)).find((x) => x.current)!.id;

describe('aparelhos do usuário', () => {
  it('lista só os aparelhos ativos do próprio usuário e marca o atual, sem o hash do token', async () => {
    const a = await register();
    const a2 = await addDevice(a);
    await register();

    const list = await devices(a);
    expect(list).toHaveLength(2);
    expect(list.filter((d) => d.current)).toHaveLength(1);
    for (const d of list) {
      expect(Object.keys(d).sort()).toEqual(['createdAt', 'current', 'id', 'lastSeenAt']);
      expect(d.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect((await devices(a2)).find((d) => d.current)!.id).not.toBe(await idOf(a));
  });

  it('revoga outro aparelho: o token dele recebe 401 e sai da lista', async () => {
    const a = await register();
    const a2 = await addDevice(a);
    const target = await idOf(a2);

    expect((await revoke(a, target)).statusCode).toBe(204);
    expect((await privacy(bearer(a2.token))).statusCode).toBe(401);
    expect((await privacy(bearer(a.token))).statusCode).toBe(200);
    expect((await devices(a)).map((d) => d.id)).not.toContain(target);
    expect((await revoke(a, target)).statusCode).toBe(404);
  });

  it('token revogado não volta pelo registro, e o id do usuário continua reivindicado', async () => {
    const a = await register();
    const a2 = await addDevice(a);
    await revoke(a, await idOf(a2));

    const again = await app.inject({ method: 'POST', url: '/auth/device', payload: { token: a2.token, legacyUserId: a.userId } });
    expect(again.statusCode).toBe(401);
    expect((await privacy(bearer(a2.token))).statusCode).toBe(401);
    // Sair do último aparelho é recusado, então o id só fica sem aparelho ativo se houver outra via; mesmo assim não é adotado.
    db.prepare('UPDATE devices SET revoked_at = ? WHERE user_id = ?').run(Date.now(), a.userId);
    expect((await register(a.userId)).userId).not.toBe(a.userId);
  });

  it('recusa revogar o último aparelho ativo, por revogação ou por saída', async () => {
    const a = await register();
    expect((await revoke(a, await idOf(a))).statusCode).toBe(409);
    expect((await logout(a)).statusCode).toBe(409);
    expect((await privacy(bearer(a.token))).statusCode).toBe(200);
  });

  it('sair revoga só o token de quem chamou', async () => {
    const a = await register();
    const a2 = await addDevice(a);

    expect((await logout(a2)).statusCode).toBe(204);
    expect((await privacy(bearer(a2.token))).statusCode).toBe(401);
    expect((await devices(a)).map((d) => d.current)).toEqual([true]);
  });

  it('não revoga aparelho de outro usuário', async () => {
    const a = await register();
    await addDevice(a);
    const b = await register();
    await addDevice(b);

    expect((await revoke(a, await idOf(b))).statusCode).toBe(404);
    expect((await privacy(bearer(b.token))).statusCode).toBe(200);
    expect((await revoke(a, randomUUID())).statusCode).toBe(404);
    expect((await revoke(a, 'nao-uuid')).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/devices' })).statusCode).toBe(401);
  });

  it('grava o último uso no máximo uma vez por hora', async () => {
    const a = await register();
    const lastSeen = () => Number((db.prepare('SELECT last_seen_at AS t FROM devices WHERE user_id = ?').get(a.userId) as { t: number }).t);
    const old = Date.now() - 2 * 3_600_000;
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE user_id = ?').run(old, a.userId);
    await privacy(bearer(a.token));
    expect(lastSeen()).toBeGreaterThan(Date.now() - 60_000);

    const recent = Date.now() - 10 * 60_000;
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE user_id = ?').run(recent, a.userId);
    await privacy(bearer(a.token));
    expect(lastSeen()).toBe(recent);
    expect((await devices(a))[0]!.lastSeenAt).toBe(new Date(recent).toISOString());
  });

  it('migra a tabela antiga: aparelhos existentes ganham id e continuam ativos', () => {
    const old = new DatabaseSync(':memory:');
    old.exec('CREATE TABLE devices (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL)');
    old.prepare('INSERT INTO devices VALUES (?, ?, ?), (?, ?, ?)').run('h1', 'u', 1, 'h2', 'u', 2);
    migrateDevices(old);
    migrateDevices(old);
    const rows = old.prepare('SELECT id, revoked_at, last_seen_at FROM devices ORDER BY created_at').all() as Record<string, unknown>[];
    expect(rows).toEqual([
      { id: expect.stringMatching(/^[0-9a-f-]{36}$/), revoked_at: null, last_seen_at: null },
      { id: expect.stringMatching(/^[0-9a-f-]{36}$/), revoked_at: null, last_seen_at: null },
    ]);
    expect(rows[0]!.id).not.toBe(rows[1]!.id);
  });
});

describe('pareamento por código', () => {
  const ids = async (d: Device) => (await devices(d)).map((x) => x.id).sort();

  it('aparelho novo entra no usuário do código, aparece nos dois e um revoga o outro', async () => {
    const a = await register();
    const { code, expiresAt } = await pairingCode(a);
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    const ttl = Date.parse(expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(PAIRING_TTL_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(PAIRING_TTL_MS);

    const token = newToken();
    // Digitado em minúsculas, sem hífen e com espaço.
    const res = await pair(` ${code.replace('-', '').toLowerCase()} `, token);
    expect(res.statusCode).toBe(200);
    const b: Device = { ...res.json<{ userId: string }>(), token };
    expect(b.userId).toBe(a.userId);

    expect(await ids(a)).toEqual(await ids(b));
    expect(await ids(a)).toHaveLength(2);
    expect((await devices(b)).find((d) => d.current)!.id).toBe(await idOf(b));

    expect((await revoke(b, await idOf(a))).statusCode).toBe(204);
    expect((await privacy(bearer(a.token))).statusCode).toBe(401);
    expect((await devices(b)).map((d) => d.current)).toEqual([true]);
  });

  it('apaga os dados do usuário antigo do aparelho novo quando ele era o único aparelho', async () => {
    const a = await register();
    const b = await register();
    setShareCrowd(b.userId, true);
    const { code } = await pairingCode(a);
    const token = newToken();

    expect((await pair(code, token, b.token)).json()).toEqual({ userId: a.userId });
    expect((await privacy(bearer(b.token))).statusCode).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ?').get(b.userId)).toEqual({ n: 0 });
    expect(db.prepare('SELECT 1 AS x FROM deleted_users WHERE user_id = ?').get(b.userId)).toEqual({ x: 1 });
    expect(getShareCrowd(b.userId)).toBe(false);
    // O id antigo não volta por `legacyUserId`.
    expect((await register(b.userId)).userId).not.toBe(b.userId);
  });

  it('só revoga o token antigo quando o usuário antigo tem outros aparelhos', async () => {
    const a = await register();
    const b = await register();
    setShareCrowd(b.userId, true);
    const b2 = await addDevice(b);

    expect((await pair((await pairingCode(a)).code, newToken(), b.token)).statusCode).toBe(200);
    expect((await privacy(bearer(b.token))).statusCode).toBe(401);
    expect((await privacy(bearer(b2.token))).json()).toEqual({ shareCrowd: true });
    expect(await devices(b2)).toHaveLength(1);
  });

  it('recusa o código vencido', async () => {
    const a = await register();
    const { code } = await pairingCode(a);
    db.prepare('UPDATE pairing_codes SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1, a.userId);

    const res = await pair(code);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'Código de pareamento inválido, vencido ou já usado' });
    expect(await devices(a)).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pairing_codes WHERE user_id = ?').get(a.userId)).toEqual({ n: 0 });
  });

  it('o código vale uma vez; repetir com o mesmo token devolve o mesmo usuário', async () => {
    const a = await register();
    const { code } = await pairingCode(a);
    const token = newToken();
    expect((await pair(code, token)).statusCode).toBe(200);

    // Resposta perdida: o aparelho novo repete com o mesmo token.
    const retry = await pair(code, token);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual({ userId: a.userId });
    expect(await devices(a)).toHaveLength(2);

    const other = await pair(code);
    expect(other.statusCode).toBe(403);
    expect(await devices(a)).toHaveLength(2);
  });

  it('gerar outro código invalida o anterior', async () => {
    const a = await register();
    const first = await pairingCode(a);
    const second = await pairingCode(a);
    expect((await pair(first.code)).statusCode).toBe(403);
    expect((await pair(second.code)).statusCode).toBe(200);
  });

  it('aparelho que já está no usuário do código recebe 409 e não gasta o código', async () => {
    const a = await register();
    const { code } = await pairingCode(a);
    expect((await pair(code, newToken(), a.token)).statusCode).toBe(409);
    expect((await pair(code)).statusCode).toBe(200);
  });

  it('apagar os dados apaga o código pendente', async () => {
    const a = await register();
    const { code } = await pairingCode(a);
    expect((await app.inject({ method: 'DELETE', url: '/me', headers: bearer(a.token) })).statusCode).toBe(200);
    expect((await pair(code)).statusCode).toBe(403);
  });

  it('gerar exige autenticação, e usar valida o corpo sem devolver o código', async () => {
    expect((await app.inject({ method: 'POST', url: '/devices/pairing-code' })).statusCode).toBe(401);
    const bad = await app.inject({ method: 'POST', url: '/auth/pair', remoteAddress: nextIp(), payload: { code: 'SEGREDO-X', token: 'curto' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toContain('SEGREDO');
  });

  it('guarda só o hash do código e não registra o código no log', async () => {
    const logs: string[] = [];
    const logged = await buildApp({
      logStream: new Writable({
        write(chunk, _enc, cb) {
          logs.push(String(chunk));
          cb();
        },
      }),
    });
    try {
      const a = await register();
      const created = await logged.inject({ method: 'POST', url: '/devices/pairing-code', headers: bearer(a.token) });
      const { code } = created.json<{ code: string }>();
      const raw = code.replace('-', '');
      expect(JSON.stringify(db.prepare('SELECT * FROM pairing_codes').all())).not.toContain(raw);
      const ok = await logged.inject({ method: 'POST', url: '/auth/pair', remoteAddress: nextIp(), payload: { code, token: newToken() } });
      expect(ok.statusCode).toBe(200);
      await logged.inject({ method: 'POST', url: '/auth/pair', remoteAddress: nextIp(), payload: { code, token: newToken() } });
      expect(logs.join('').length).toBeGreaterThan(0);
      for (const v of [code, raw]) expect(logs.join('')).not.toContain(v);
    } finally {
      await logged.close();
    }
  });

  it('limita as tentativas por IP: depois do limite, nem o código certo passa', async () => {
    const a = await register();
    const { code } = await pairingCode(a);
    const ip = '10.200.0.1';
    for (let i = 0; i < PAIRING_RATE.redeemPerIp; i++) expect((await pair('AAAA-AAAA', newToken(), undefined, ip)).statusCode).toBe(403);
    const blocked = await pair(code, newToken(), undefined, ip);
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // Outro IP ainda usa o código, que não foi gasto.
    expect((await pair(code)).statusCode).toBe(200);
  });

  it('limita as tentativas no total, vindas de qualquer IP', async () => {
    const saved = { ...PAIRING_RATE };
    PAIRING_RATE.redeemTotal = 3;
    const limited = await buildApp({ logger: false });
    Object.assign(PAIRING_RATE, saved);
    try {
      const a = await register();
      const { code } = await pairingCode(a);
      const attempt = (c: string) => limited.inject({ method: 'POST', url: '/auth/pair', remoteAddress: nextIp(), payload: { code: c, token: newToken() } });
      for (let i = 0; i < 3; i++) expect((await attempt('BBBB-BBBB')).statusCode).toBe(403);
      expect((await attempt(code)).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('limita os códigos gerados por usuário', async () => {
    const a = await register();
    for (let i = 0; i < PAIRING_RATE.createPerUser; i++) await pairingCode(a);
    expect((await app.inject({ method: 'POST', url: '/devices/pairing-code', headers: bearer(a.token) })).statusCode).toBe(429);
  });
});
