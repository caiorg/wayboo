import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';

const geocode = vi.hoisted(() => vi.fn(async () => []));
vi.mock('../src/providers/geo-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/providers/geo-services')>()),
  geocode,
}));

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp({ logger: false });
});
afterAll(() => app.close());
beforeEach(() => geocode.mockClear());

const get = (query: string) => app.inject({ method: 'GET', url: `/geocode?q=rua&${query}` });

describe('GET /geocode', () => {
  it.each(['lat=999&lon=0', 'lat=-90.1&lon=0', 'lat=0&lon=180.1', 'lat=0&lon=-999', 'lat=abc&lon=0', 'lat=0&lon=abc'])(
    'responde 400 sem chamar o provedor para %s',
    async (query) => {
      const res = await get(query);
      expect(res.statusCode).toBe(400);
      expect(geocode).not.toHaveBeenCalled();
    },
  );

  it('aceita os limites da faixa e repassa o ponto ao provedor', async () => {
    const res = await get('lat=-90&lon=180');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ results: [] });
    expect(geocode).toHaveBeenCalledWith('rua', { lat: -90, lon: 180 });
  });

  it('sem lat e lon busca sem ponto de proximidade', async () => {
    const res = await get('');
    expect(res.statusCode).toBe(200);
    expect(geocode).toHaveBeenCalledWith('rua', undefined);
  });
});
