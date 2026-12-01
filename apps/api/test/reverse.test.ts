import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';

const reverseGeocode = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../src/providers/geo-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/providers/geo-services')>()),
  reverseGeocode,
}));

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp({ logger: false });
});
afterAll(() => app.close());
beforeEach(() => reverseGeocode.mockClear());

const get = (query: string) => app.inject({ method: 'GET', url: `/reverse?${query}` });

describe('GET /reverse', () => {
  it.each(['lat=999&lon=0', 'lat=-90.1&lon=0', 'lat=0&lon=180.1', 'lat=0&lon=-999', 'lat=abc&lon=0', 'lon=0'])(
    'responde 400 sem chamar o provedor para %s',
    async (query) => {
      const res = await get(query);
      expect(res.statusCode).toBe(400);
      expect(reverseGeocode).not.toHaveBeenCalled();
    },
  );

  it('aceita os limites da faixa e repassa números ao provedor', async () => {
    const res = await get('lat=-90&lon=180');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: null });
    expect(reverseGeocode).toHaveBeenCalledWith(-90, 180);
  });
});
