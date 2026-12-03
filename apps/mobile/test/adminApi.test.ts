import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ async: new Map<string, string>() }));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-constants', () => ({ default: { expoConfig: null } }));
vi.mock('expo-crypto', () => ({
  randomUUID: () => crypto.randomUUID(),
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => h.async.get(k) ?? null,
    setItem: async (k: string, v: string) => void h.async.set(k, v),
    removeItem: async (k: string) => void h.async.delete(k),
  },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

type Call = { route: string; body: unknown; auth: string | undefined };

/** Registra o aparelho e responde às rotas de admin com `reply`. */
function fakeServer(reply: (route: string, body: unknown) => Response) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const route = `${init.method} ${u.pathname}${u.search}`;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (u.pathname === '/auth/device') return Response.json({ userId: 'u-1' });
    calls.push({ route, body, auth: (init.headers as Record<string, string>).authorization });
    return reply(route, body);
  });
  return { fetch, calls };
}

beforeEach(() => {
  h.async.clear();
  vi.resetModules();
});

describe('api.admin', () => {
  it('manda as rotas e corpos da API, com o token do aparelho', async () => {
    const server = fakeServer(() => Response.json({}));
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');

    await api.admin.me();
    await api.admin.activate('ABCD-EFGH-JKMN-PQRS');
    await api.admin.totpSetup();
    await api.admin.totpConfirm('123456');
    await api.admin.settings();
    await api.admin.setSetting('liveTrafficMinUsers', 5, '111111');
    await api.admin.setSetting('liveWindowMin', null, '222222');
    await api.admin.log();
    await api.admin.log(42);
    await api.admin.developers();
    await api.admin.setDeveloper('3f2504e0-4f89-11d3-9a0c-0305e82c3301', true, '333333');

    expect(server.calls.map((c) => [c.route, c.body])).toEqual([
      ['GET /admin/me', undefined],
      ['POST /admin/activate', { code: 'ABCD-EFGH-JKMN-PQRS' }],
      ['POST /admin/totp/setup', {}],
      ['POST /admin/totp/confirm', { totp: '123456' }],
      ['GET /admin/settings', undefined],
      ['PUT /admin/settings/liveTrafficMinUsers', { value: 5, totp: '111111' }],
      ['PUT /admin/settings/liveWindowMin', { value: null, totp: '222222' }],
      ['GET /admin/log?limit=50', undefined],
      ['GET /admin/log?limit=50&before=42', undefined],
      ['GET /admin/developers', undefined],
      ['PUT /admin/developers/3f2504e0-4f89-11d3-9a0c-0305e82c3301', { developer: true, totp: '333333' }],
    ]);
    expect(server.calls.every((c) => c.auth?.startsWith('Bearer '))).toBe(true);
  });

  it('403, 409 e 429 chegam com status, mensagem e Retry-After', async () => {
    const { adminErrorMessage } = await import('../src/lib/devMode');
    const server = fakeServer((route) => {
      if (route.startsWith('GET /admin/settings')) return Response.json({ error: 'Esta conta não tem o papel de desenvolvedor' }, { status: 403 });
      if (route.startsWith('POST /admin/totp/setup')) return Response.json({ error: 'O autenticador já está cadastrado' }, { status: 409 });
      return Response.json({ error: 'Muitas tentativas de ativação. Tente de novo em 120 s.' }, { status: 429, headers: { 'retry-after': '120' } });
    });
    vi.stubGlobal('fetch', server.fetch);
    const { api } = await import('../src/lib/api');

    const e403 = await api.admin.settings().catch((e: unknown) => e);
    expect(e403).toMatchObject({ status: 403 });
    expect(adminErrorMessage(e403)).toBe('Esta conta não tem o papel de desenvolvedor');

    const e409 = await api.admin.totpSetup().catch((e: unknown) => e);
    expect(e409).toMatchObject({ status: 409, message: 'O autenticador já está cadastrado' });

    const e429 = await api.admin.activate('x').catch((e: unknown) => e);
    expect(e429).toMatchObject({ status: 429, retryAfter: '120' });
    expect(adminErrorMessage(e429)).toBe('Muitas tentativas. Tente de novo em 2 minutos.');
  });
});

describe('modo desenvolvedor no aparelho', () => {
  it('fica desligado por padrão e persiste depois de ligado', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const { useSettings, settingsHydration } = await import('../src/lib/store');
    await settingsHydration;
    expect(useSettings.getState().devMode).toBe(false);
    useSettings.getState().set({ devMode: true });
    await vi.waitFor(() => expect(JSON.parse(h.async.get('wayboo-settings') ?? '{}').state?.devMode).toBe(true));

    vi.resetModules();
    const again = await import('../src/lib/store');
    await again.settingsHydration;
    expect(again.useSettings.getState().devMode).toBe(true);
  });
});
