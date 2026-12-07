import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  async: new Map<string, string>(),
  secure: new Map<string, string>(),
  /** Enquanto definida, toda gravação no AsyncStorage espera esta promessa. */
  saveGate: null as Promise<void> | null,
  saveFails: false,
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-constants', () => ({ default: { expoConfig: null } }));
vi.mock('expo-crypto', () => ({
  randomUUID: () => crypto.randomUUID(),
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => h.async.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      if (h.saveGate) await h.saveGate;
      if (h.saveFails) throw new Error('disco cheio');
      h.async.set(k, v);
    },
    removeItem: async (k: string) => void h.async.delete(k),
  },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => h.secure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void h.secure.set(k, v),
  deleteItemAsync: async (k: string) => void h.secure.delete(k),
}));

/** Imita `registerDevice`, `deviceOfToken`, `DELETE /me` e a revogação de aparelhos da API. */
function fakeServer() {
  const devices = new Map<string, string>();
  /** Tokens revogados: recebem 401 nas rotas e no registro. */
  const revoked = new Set<string>();
  const registered: string[] = [];
  /** Chamadas autenticadas, com o token usado. */
  const calls: { route: string; token: string }[] = [];
  /** Segura a próxima resposta da rota (o servidor já processou o pedido) até `release`. */
  const held = new Map<string, { reached: () => void; gate: Promise<void> }>();
  const hold = (route: string) => {
    let release!: () => void;
    let reached!: () => void;
    const arrived = new Promise<void>((r) => (reached = r));
    held.set(route, { reached, gate: new Promise<void>((r) => (release = r)) });
    return { arrived, release };
  };
  const json = async (route: string, status: number, body: unknown) => {
    const h = held.get(route);
    if (h) {
      held.delete(route);
      h.reached();
      await h.gate;
    }
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  };
  /** Enquanto definido, `POST /auth/device` responde 429 com este `Retry-After`. */
  let limited: string | null = null;
  const limit = (retryAfter: string | null) => void (limited = retryAfter);
  /** Códigos de pareamento: usuário, validade e o token que usou. */
  const codes = new Map<string, { userId: string; expiresAt: number; usedBy: string | null }>();
  const issueCode = (userId: string) => {
    const code = `WAYB-${2000 + codes.size}`;
    codes.set(code, { userId, expiresAt: Date.now() + 300_000, usedBy: null });
    return code;
  };
  /** Corpos recebidos em `POST /auth/pair`. */
  const pairBodies: { code: string; token: string; currentToken?: string }[] = [];
  /** Enquanto definido, `POST /auth/pair` responde 429 com este `Retry-After`. */
  let pairLimited: string | null = null;
  const pairLimit = (retryAfter: string | null) => void (pairLimited = retryAfter);
  const devicesOf = (userId: string) => [...devices].filter(([t, u]) => u === userId && !revoked.has(t)).map(([t]) => t);
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const route = `${init.method} ${path}`;
    if (path === '/auth/pair') {
      if (pairLimited !== null) {
        return new Response(JSON.stringify({ error: 'Muitas tentativas de pareamento.' }), { status: 429, headers: { 'retry-after': pairLimited } });
      }
      const body = JSON.parse(String(init.body)) as (typeof pairBodies)[number];
      pairBodies.push(body);
      const c = codes.get(body.code);
      if (!c || c.expiresAt <= Date.now() || (c.usedBy !== null && c.usedBy !== body.token)) {
        return json(route, 403, { error: 'Código de pareamento inválido, vencido ou já usado' });
      }
      if (c.usedBy === null) {
        const old = body.currentToken && !revoked.has(body.currentToken) ? devices.get(body.currentToken) : undefined;
        if (old === c.userId) return json(route, 409, { error: 'Este aparelho já está conectado a essa conta' });
        if (old !== undefined) {
          if (devicesOf(old).length > 1) revoked.add(body.currentToken!);
          else for (const [t, u] of devices) if (u === old) devices.delete(t);
        }
        devices.set(body.token, c.userId);
        c.usedBy = body.token;
      }
      return json(route, 200, { userId: c.userId });
    }
    if (path === '/auth/device') {
      if (limited !== null) {
        return new Response(JSON.stringify({ error: 'Muitos registros deste endereço; tente mais tarde' }), {
          status: 429,
          headers: { 'retry-after': limited },
        });
      }
      const { token, legacyUserId } = JSON.parse(String(init.body)) as { token: string; legacyUserId?: string };
      if (revoked.has(token)) return json(route, 401, { error: 'Token revogado' });
      const known = devices.get(token);
      if (known) return json(route, 200, { userId: known });
      const claimed = [...devices.values()].includes(legacyUserId ?? '');
      const userId = legacyUserId && !claimed ? legacyUserId : crypto.randomUUID();
      devices.set(token, userId);
      registered.push(userId);
      return json(route, 200, { userId });
    }
    const token = String((init.headers as Record<string, string>).authorization ?? '').replace('Bearer ', '');
    calls.push({ route, token });
    const userId = revoked.has(token) ? undefined : devices.get(token);
    if (!userId) return json(route, 401, { error: 'token inválido' });
    if (path === '/auth/logout') {
      const active = [...devices].filter(([t, u]) => u === userId && !revoked.has(t));
      if (active.length === 1) return json(route, 409, { error: 'Este é o único aparelho conectado.' });
      revoked.add(token);
      return json(route, 204, null);
    }
    if (route === 'POST /devices/pairing-code') {
      const code = issueCode(userId);
      return json(route, 200, { code, expiresAt: new Date(codes.get(code)!.expiresAt).toISOString() });
    }
    if (path === '/me' && init.method === 'DELETE') {
      for (const [t, u] of devices) if (u === userId) devices.delete(t);
      return json(route, 200, { deleted: { trips: 3 } });
    }
    return json(route, 200, { shareCrowd: false });
  });
  /** Outro aparelho do usuário, criado direto no servidor falso. */
  const addDevice = (userId: string) => devices.set(crypto.randomUUID(), userId);
  return { fetch, registered, calls, hold, limit, revoked, addDevice, codes, issueCode, pairBodies, pairLimit, devicesOf };
}

beforeEach(() => {
  h.async.clear();
  h.secure.clear();
  h.saveGate = null;
  h.saveFails = false;
  vi.resetModules();
});

describe('apagar os dados', () => {
  /** Responde 200 com HTML na `route`, depois de o servidor falso processar o pedido. */
  const htmlOn = (server: ReturnType<typeof fakeServer>, route: string) =>
    vi.fn(async (url: string, init: RequestInit) => {
      const res = await server.fetch(url, init);
      return `${init.method} ${new URL(url).pathname}` === route ? new Response('<html></html>', { status: 200 }) : res;
    });

  it('2xx com corpo ilegível no DELETE /me troca a identidade', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', htmlOn(server, 'DELETE /me'));
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);
    await api.privacy();
    const before = useSettings.getState().userId;

    await expect(api.deleteMyData()).resolves.toEqual({ deleted: {} });
    expect(useSettings.getState().userId).not.toBe(before);
    expect(useSettings.getState().credentials[url]).toBeUndefined();
  });

  it('2xx com corpo ilegível no registro antes do DELETE /me não troca a identidade', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', htmlOn(server, 'POST /auth/device'));
    const { api } = await import('../src/lib/api');
    const { useSettings } = await import('../src/lib/store');
    const before = useSettings.getState().userId;

    await expect(api.deleteMyData()).rejects.toMatchObject({ status: 0, path: '/auth/device' });
    expect(useSettings.getState().userId).toBe(before);
    expect(server.calls.some((c) => c.route === 'DELETE /me')).toBe(false);
  });

  it('gera token e id novos e o servidor registra um usuário novo', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);
    // Id exibido em Ajustes (`settings.tsx`).
    const shownId = () => useSettings.getState().credentials[url]?.userId ?? useSettings.getState().userId;

    await api.privacy();
    const before = useSettings.getState().credentials[url]!;
    expect(before.userId).toBe(shownId());
    await vi.waitFor(() => expect([...h.secure.values()]).toContain(before.token));

    await api.deleteMyData();
    expect(shownId()).not.toBe(before.userId);
    expect(useSettings.getState().credentials[url]).toBeUndefined();

    await api.privacy();
    const after = useSettings.getState().credentials[url]!;
    expect(after.token).not.toBe(before.token);
    expect(after.userId).not.toBe(before.userId);
    expect(after.userId).toBe(shownId());
    expect(server.registered).toEqual([before.userId, after.userId]);
    // A credencial antiga sai do aparelho.
    await vi.waitFor(() => expect([...h.secure.values()]).not.toContain(before.token));
  });

  it('registro pendente durante o DELETE não restaura nem repassa a credencial antiga', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);

    await api.privacy();
    const old = useSettings.getState().credentials[url]!;

    // O servidor apaga, mas a resposta do DELETE demora.
    const del = server.hold('DELETE /me');
    const deleting = api.deleteMyData();
    await del.arrived;
    // Uma escrita leva 401 e registra o token antigo de novo; a resposta do registro também demora.
    const reg = server.hold('POST /auth/device');
    const stale = api.report('police', { lat: -23.5, lon: -46.6 });
    await reg.arrived;

    del.release();
    await deleting;
    const newId = useSettings.getState().userId;
    expect(newId).not.toBe(old.userId);

    // Chamada depois do reset: não reaproveita o registro antigo.
    await api.privacy();
    const fresh = useSettings.getState().credentials[url]!;
    expect(fresh.token).not.toBe(old.token);
    expect(fresh.userId).toBe(newId);

    // O registro antigo responde depois do reset: a escrita falha em vez de ir com o token antigo.
    const sent = server.calls.length;
    reg.release();
    await expect(stale).rejects.toThrow();
    expect(server.calls.slice(sent)).toEqual([]);
    expect(useSettings.getState().credentials[url]).toEqual(fresh);
    expect(useSettings.getState().userId).toBe(newId);
  });

  it('só conclui depois de salvar a identidade nova no aparelho', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const { api } = await import('../src/lib/api');
    const store = await import('../src/lib/store');
    await api.privacy();
    const oldId = store.useSettings.getState().userId;

    let release!: () => void;
    h.saveGate = new Promise<void>((r) => (release = r));
    let done = false;
    const deleting = api.deleteMyData().then(() => (done = true));
    await vi.waitFor(() => expect(store.useSettings.getState().userId).not.toBe(oldId));
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);

    release();
    h.saveGate = null;
    await deleting;
    // Reabertura: a identidade salva é a nova.
    vi.resetModules();
    const reopened = await import('../src/lib/store');
    await reopened.settingsHydration;
    expect(reopened.useSettings.getState().userId).toBe(store.useSettings.getState().userId);
    expect(reopened.useSettings.getState().userId).not.toBe(oldId);
  });

  it('avisa quando apagou no servidor mas não salvou a identidade nova', async () => {
    vi.stubGlobal('fetch', fakeServer().fetch);
    const { api } = await import('../src/lib/api');
    await api.privacy();

    h.saveFails = true;
    await expect(api.deleteMyData()).rejects.toThrow(/apagados no servidor/);
  });

  it('escrita que leva 401 depois do reset não é reenviada com a identidade nova', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    await api.privacy();

    const del = server.hold('DELETE /me');
    const deleting = api.deleteMyData();
    await del.arrived;
    // O servidor já apagou: a escrita leva 401, mas a resposta só chega depois do reset.
    const write = server.hold('POST /alerts');
    const stale = api.report('police', { lat: -23.5, lon: -46.6 });
    await write.arrived;
    del.release();
    await deleting;

    const sent = server.calls.length;
    write.release();
    await expect(stale).rejects.toThrow();
    expect(server.calls.slice(sent).filter((c) => c.route === 'POST /alerts')).toEqual([]);
  });
});

describe('aparelhos', () => {
  it('token revogado em outro aparelho: vira usuário novo e não repete a chamada do usuário antigo', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);

    await api.privacy();
    const before = useSettings.getState().credentials[url]!;
    server.revoked.add(before.token);

    // O DELETE era do usuário antigo: com o token novo, apagaria os dados do usuário novo.
    await expect(api.deleteMyData()).rejects.toThrow(/desconectado/);
    const after = useSettings.getState().credentials[url]!;
    expect(after.token).not.toBe(before.token);
    expect(after.userId).not.toBe(before.userId);
    expect(after.userId).toBe(useSettings.getState().userId);
    expect(server.registered).toEqual([before.userId, after.userId]);
    expect(server.calls.filter((c) => c.token === after.token)).toEqual([]);

    await expect(api.privacy()).resolves.toEqual({ shareCrowd: false });
    expect(server.calls.at(-1)).toEqual({ route: 'GET /privacy', token: after.token });
    expect(server.registered).toHaveLength(2);
  });

  it('sair descarta a credencial e o id local; a próxima chamada registra um usuário novo', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);

    await api.privacy();
    const before = useSettings.getState().credentials[url]!;
    const localId = useSettings.getState().userId;
    server.addDevice(before.userId!);

    await api.logout();
    expect(server.revoked.has(before.token)).toBe(true);
    expect(useSettings.getState().credentials[url]).toBeUndefined();
    expect(useSettings.getState().userId).not.toBe(localId);

    await api.privacy();
    expect(useSettings.getState().credentials[url]!.userId).not.toBe(before.userId);
  });

  it('resposta atrasada do logout não descarta o usuário novo criado por uma chamada concorrente', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);

    await api.privacy();
    server.addDevice(useSettings.getState().credentials[url]!.userId!);

    // O servidor já revogou, mas a resposta do logout demora.
    const out = server.hold('POST /auth/logout');
    const leaving = api.logout();
    await out.arrived;
    // Outra chamada leva 401 e registra um usuário novo pela recuperação.
    await expect(api.privacy()).rejects.toThrow(/desconectado/);
    const fresh = useSettings.getState().credentials[url];
    const freshId = useSettings.getState().userId;

    out.release();
    await leaving;
    expect(useSettings.getState().credentials[url]).toEqual(fresh);
    expect(useSettings.getState().userId).toBe(freshId);
  });

  it('sair do único aparelho é recusado e mantém a credencial', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api, ApiError } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);

    await api.privacy();
    const before = useSettings.getState().credentials[url];
    const localId = useSettings.getState().userId;

    const err = await api.logout().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).status).toBe(409);
    expect(useSettings.getState().credentials[url]).toEqual(before);
    expect(useSettings.getState().userId).toBe(localId);
  });
});

describe('pareamento', () => {
  async function setup(fetchImpl?: (server: ReturnType<typeof fakeServer>) => unknown) {
    const server = fakeServer();
    vi.stubGlobal('fetch', fetchImpl ? fetchImpl(server) : server.fetch);
    const { api, ApiError, UnreadableResponseError } = await import('../src/lib/api');
    const { pairingErrorMessage } = await import('../src/lib/pairing');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);
    await api.privacy();
    const before = useSettings.getState().credentials[url]!;
    const localId = useSettings.getState().userId;
    // O outro aparelho, já conectado, que gerou o código.
    const other = crypto.randomUUID();
    server.addDevice(other);
    const unchanged = () => {
      expect(useSettings.getState().credentials[url]).toEqual(before);
      expect(useSettings.getState().userId).toBe(localId);
    };
    return { server, api, ApiError, UnreadableResponseError, pairingErrorMessage, useSettings, url, before, localId, other, unchanged };
  }

  it('gera o código no aparelho conectado', async () => {
    const { api, server, before } = await setup();
    const r = await api.pairingCode();
    expect(server.codes.get(r.code)).toMatchObject({ userId: before.userId, usedBy: null });
    expect(Date.parse(r.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('entra no usuário do código, troca a identidade local e o servidor apaga o usuário antigo', async () => {
    const { api, server, useSettings, url, before, localId, other } = await setup();
    const code = server.issueCode(other);

    await expect(api.pair(code)).resolves.toEqual({ userId: other });
    const after = useSettings.getState().credentials[url]!;
    expect(after.userId).toBe(other);
    expect(after.token).not.toBe(before.token);
    expect(useSettings.getState().userId).not.toBe(localId);
    expect(server.pairBodies).toEqual([{ code, token: after.token, currentToken: before.token }]);
    expect(server.devicesOf(before.userId!)).toEqual([]);
    expect(server.devicesOf(other)).toHaveLength(2);
    // Gravado no aparelho: o token novo foi para o secure store.
    expect([...h.secure.values()]).toContain(after.token);

    await api.privacy();
    expect(server.calls.at(-1)).toEqual({ route: 'GET /privacy', token: after.token });
    expect(server.registered).toEqual([before.userId]);
  });

  it('código vencido: mensagem clara e nada muda no aparelho', async () => {
    const { api, ApiError, server, pairingErrorMessage, other, unchanged } = await setup();
    const code = server.issueCode(other);
    server.codes.get(code)!.expiresAt = Date.now() - 1;

    const err = await api.pair(code).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).status).toBe(403);
    expect(pairingErrorMessage(err)).toBe('Código inválido, vencido ou já usado. Gere outro no aparelho conectado.');
    unchanged();
  });

  it('código já usado por outro aparelho: recusado, e nada muda', async () => {
    const { api, server, other, unchanged } = await setup();
    const code = server.issueCode(other);
    server.codes.get(code)!.usedBy = 'token-de-outro-aparelho';

    await expect(api.pair(code)).rejects.toMatchObject({ status: 403 });
    unchanged();
    expect(server.devicesOf(other)).toHaveLength(1);
  });

  it('resposta perdida: repetir o mesmo código reusa o token e conclui', async () => {
    let lose = true;
    const { api, UnreadableResponseError, server, useSettings, url, other, unchanged } = await setup((server) =>
      vi.fn(async (u: string, init: RequestInit) => {
        const res = await server.fetch(u, init);
        if (lose && new URL(u).pathname === '/auth/pair') {
          lose = false;
          return new Response('<html></html>', { status: 200 });
        }
        return res;
      }),
    );
    const code = server.issueCode(other);

    await expect(api.pair(code)).rejects.toBeInstanceOf(UnreadableResponseError);
    unchanged();
    await expect(api.pair(code)).resolves.toEqual({ userId: other });
    expect(server.pairBodies[1]!.token).toBe(server.pairBodies[0]!.token);
    expect(useSettings.getState().credentials[url]!.token).toBe(server.pairBodies[0]!.token);
    expect(server.devicesOf(other)).toHaveLength(2);
  });

  it('muitas tentativas (429): mostra a espera, e nada muda', async () => {
    const { api, server, pairingErrorMessage, other, unchanged } = await setup();
    server.pairLimit('120');

    const err = await api.pair(server.issueCode(other)).catch((e: unknown) => e);
    expect(pairingErrorMessage(err)).toBe('Muitas tentativas. Tente de novo em 2 minutos.');
    unchanged();
  });

  it('pareamento que termina depois de sair ou apagar os dados não instala a credencial', async () => {
    const { api, server, useSettings, url, other } = await setup();
    const held = server.hold('POST /auth/pair');
    const pairing = api.pair(server.issueCode(other));
    await held.arrived;
    // Saída concluída enquanto a resposta do pareamento não chegou.
    useSettings.getState().resetIdentity(url);
    const afterLogout = useSettings.getState().userId;
    held.release();

    await expect(pairing).rejects.toThrow(/mudou durante o pareamento/);
    expect(useSettings.getState().userId).toBe(afterLogout);
    expect(useSettings.getState().credentials[url]).toBeUndefined();
  });

  it('dados apagados enquanto o pareamento espera o registro: não pareia', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');
    const { normalizeApiUrl, useSettings } = await import('../src/lib/store');
    const url = normalizeApiUrl(useSettings.getState().apiUrl);
    const other = crypto.randomUUID();
    server.addDevice(other);

    const registration = server.hold('POST /auth/device');
    const first = api.privacy().catch((e: unknown) => e);
    await registration.arrived;
    const pairing = api.pair(server.issueCode(other));
    // O pareamento chega à espera do registro.
    await new Promise((r) => setTimeout(r, 0));
    // `DELETE /me` concluído enquanto o registro não respondeu.
    useSettings.getState().resetIdentity(url);
    const afterDelete = useSettings.getState().userId;
    registration.release();

    await expect(pairing).rejects.toThrow(/apagados durante a chamada/);
    await first;
    expect(server.pairBodies).toEqual([]);
    expect(useSettings.getState().userId).toBe(afterDelete);
    expect(useSettings.getState().credentials[url]?.userId).not.toBe(other);
  });

  it('recusa um segundo pareamento enquanto o primeiro não terminou', async () => {
    const { api, server, useSettings, url, other } = await setup();
    const held = server.hold('POST /auth/pair');
    const first = api.pair(server.issueCode(other));
    await held.arrived;

    await expect(api.pair('WAYB-9999')).rejects.toThrow(/em andamento/);
    held.release();
    await expect(first).resolves.toEqual({ userId: other });
    expect(server.pairBodies).toHaveLength(1);
    expect(useSettings.getState().credentials[url]!.userId).toBe(other);
  });

  it('401 durante o pareamento espera o pareamento e não registra um usuário novo por cima', async () => {
    const { api, server, useSettings, url, before, other } = await setup();
    // Com outro aparelho na conta antiga, o servidor só revoga o token deste.
    server.addDevice(before.userId!);
    const held = server.hold('POST /auth/pair');
    const pairing = api.pair(server.issueCode(other));
    await held.arrived;
    // O servidor já revogou o token antigo; esta chamada leva 401.
    const sent = server.calls.length;
    const old = api.privacy();
    await vi.waitFor(() => expect(server.calls.slice(sent)).toEqual([{ route: 'GET /privacy', token: before.token }]));
    // Tempo para a recuperação do 401 agir antes da resposta do pareamento.
    await new Promise((r) => setTimeout(r, 20));
    held.release();

    await expect(pairing).resolves.toEqual({ userId: other });
    await expect(old).rejects.toThrow(/durante a chamada/);
    expect(useSettings.getState().credentials[url]).toEqual({ token: server.pairBodies[0]!.token, userId: other });
    expect(server.registered).toEqual([before.userId]);
  });

  it('escrita do usuário antigo em curso não segue com a identidade nova', async () => {
    let reached!: () => void;
    const arrived = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api, server, useSettings, url, other } = await setup((server) =>
      vi.fn(async (u: string, init: RequestInit) => {
        // O PUT sai antes do pareamento, mas chega ao servidor depois dele.
        if (`${init.method} ${new URL(u).pathname}` === 'PUT /privacy') {
          reached();
          await gate;
        }
        return server.fetch(u, init);
      }),
    );

    const write = api.setPrivacy({ shareCrowd: true });
    await arrived;
    await api.pair(server.issueCode(other));
    release();
    await expect(write).rejects.toThrow(/durante a chamada/);
    const fresh = useSettings.getState().credentials[url]!.token;
    expect(server.calls.filter((c) => c.route === 'PUT /privacy' && c.token === fresh)).toEqual([]);
  });
});

describe('registro limitado (429)', () => {
  afterEach(() => vi.useRealTimers());

  const registrations = (server: ReturnType<typeof fakeServer>) =>
    server.fetch.mock.calls.filter(([url]) => new URL(url).pathname === '/auth/device').length;

  it('só tenta registrar de novo depois do Retry-After e avisa com mensagem clara', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api, RegistrationLimitError } = await import('../src/lib/api');

    server.limit('120');
    await expect(api.privacy()).rejects.toThrow('Muitos registros desta rede. Tente de novo em 2 min.');
    expect(registrations(server)).toBe(1);

    // O servidor já liberaria, mas o app respeita a espera e nem chama o registro.
    server.limit(null);
    vi.setSystemTime(Date.now() + 119_000);
    const early = api.privacy();
    await expect(early).rejects.toBeInstanceOf(RegistrationLimitError);
    await expect(early).rejects.toThrow('Tente de novo em 1 s.');
    expect(registrations(server)).toBe(1);

    vi.setSystemTime(Date.now() + 1_000);
    await expect(api.privacy()).resolves.toEqual({ shareCrowd: false });
    expect(registrations(server)).toBe(2);
  });

  it('aceita Retry-After como data HTTP', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');

    server.limit(new Date(Date.now() + 45_000).toUTCString());
    await expect(api.privacy()).rejects.toThrow(/Tente de novo em 4[45] s\./);
    server.limit(null);
    vi.setSystemTime(Date.now() + 30_000);
    await expect(api.privacy()).rejects.toThrow(/Muitos registros/);
    expect(registrations(server)).toBe(1);
  });

  it('sem Retry-After válido, espera um minuto', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');

    server.limit('abc');
    await expect(api.privacy()).rejects.toThrow('Tente de novo em 1 min.');
    server.limit(null);
    vi.setSystemTime(Date.now() + 60_000);
    await expect(api.privacy()).resolves.toEqual({ shareCrowd: false });
  });
});
