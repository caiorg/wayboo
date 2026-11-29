import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';

vi.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(n) }));
// O secure store real não carrega fora do app; aqui não há chave de IA própria.
vi.mock('../src/lib/aiKey', () => ({ readAiKey: async () => null }));
vi.mock('../src/lib/store', () => {
  const state = { apiUrl: 'http://x', userId: 'u1', credentials: { 'http://x': { token: 't', userId: 'u1' } }, set: () => {}, setCredential: () => {} };
  return {
    normalizeApiUrl: (u: string) => u.replace(/\/$/, ''),
    settingsHydration: Promise.resolve(null),
    settingsSaved: async () => {},
    timeZone: () => 'UTC',
    useSettings: { getState: () => state, persist: { hasHydrated: () => true } },
  };
});

/** Resposta 200 cujo corpo vem de `json`. */
const ok = (json: () => Promise<unknown>) => ({ ok: true, status: 200, json }) as unknown as Response;

describe('leitura da resposta', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('devolve o JSON da resposta', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(async () => ({ tables: {} }))));
    await expect(api.exportMyData()).resolves.toEqual({ tables: {} });
  });

  it('o timeout também vale para a leitura do corpo', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) =>
        ok(() => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))),
      ),
    );
    let settled = false;
    // A leitura abortada não vira sucesso vazio. O `expect` vem antes dos timers para a rejeição não ficar sem tratamento.
    const rejected = expect(api.exportMyData().finally(() => (settled = true))).rejects.toMatchObject({ status: 0 });
    await vi.advanceTimersByTimeAsync(29999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
  });

  // `res.json()` rejeita: conexão caiu no meio do corpo ou o servidor mandou HTML com status 200.
  const unreadable = () => ok(async () => Promise.reject(new SyntaxError('Unexpected token <')));
  const calls: [string, () => Promise<unknown>][] = [
    ['alertas', () => api.alerts({ minLat: 0, minLon: 0, maxLat: 1, maxLon: 1 })],
    ['voto', () => api.vote('a1', true)],
    ['sugestões', () => api.suggestions({ lat: 0, lon: 0 })],
    ['plano', () => api.plan({ origin: { lat: 0, lon: 0 }, destination: { lat: 1, lon: 1 } } as never)],
    ['insights', () => api.insights()],
    ['exportação', () => api.exportMyData()],
    ['health', () => api.health()],
  ];
  it.each(calls)('%s: corpo ilegível numa resposta 200 vira erro, não sucesso vazio', async (_, call) => {
    vi.stubGlobal('fetch', vi.fn(async () => unreadable()));
    await expect(call()).rejects.toMatchObject({ status: 0, message: expect.stringContaining('Resposta inválida ou incompleta') });
  });

  it('alertas: JSON sem a lista numa resposta 200 vira erro, não lista vazia', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(async () => ({}))));
    await expect(api.alerts({ minLat: 0, minLon: 0, maxLat: 1, maxLon: 1 })).rejects.toMatchObject({ status: 0 });
  });

  it('voto: JSON sem o id numa resposta 200 vira erro, não confirmação', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(async () => ({}))));
    await expect(api.vote('a1', true)).rejects.toMatchObject({ status: 0 });
  });

  it('204 sem corpo continua resolvendo', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await expect(api.revokeDevice('d1')).resolves.toEqual({});
  });

  it('erro HTTP com corpo ilegível usa o status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: () => Promise.reject(new SyntaxError('x')) }) as unknown as Response));
    await expect(api.exportMyData()).rejects.toMatchObject({ status: 502, message: 'Erro 502' });
  });

  it('erro HTTP usa a mensagem do servidor', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Erro interno' }) }) as unknown as Response));
    await expect(api.exportMyData()).rejects.toMatchObject({ status: 500, message: 'Erro interno' });
  });
});
