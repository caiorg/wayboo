import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeocodeResult } from '../src/providers/geo-services';
import { assistant } from '../src/services/assistant';

const UDI = { lat: -18.9186, lon: -48.2772 };
const TZ = 'America/Sao_Paulo';

const geocode = vi.hoisted(() => vi.fn<() => Promise<GeocodeResult[]>>());
const countryAt = vi.hoisted(() => vi.fn(async () => 'BR' as string | null));
vi.mock('../src/providers/geo-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/providers/geo-services')>()),
  geocode,
  countryAt,
}));
vi.mock('../src/ai/planner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ai/planner')>();
  return { ...actual, parseIntent: async (text: string) => ({ intent: actual.heuristicIntent(text), provider: 'regras' }) };
});
/** O plano não interessa aqui: só se o assistente chegou a pedir a rota e para onde. */
const plan = vi.hoisted(() => vi.fn(async () => Promise.reject(new Error('planejou'))));
vi.mock('../src/services/planning', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/planning')>()),
  plan,
}));

const pune: GeocodeResult = {
  name: 'Sky One Corporate Park',
  label: 'Pune · Maharashtra · India',
  lat: 18.55,
  lon: 73.9,
  category: 'building:commercial',
  distanceM: 14_000_000,
  countryCode: 'IN',
  area: ['Pune', 'Maharashtra', 'India'],
};
const ask = (text: string) => assistant('u1', text, UDI, TZ, () => {});

beforeEach(() => {
  geocode.mockReset();
  countryAt.mockClear();
  plan.mockClear();
});

describe('assistente com destino longe', () => {
  it('pedido local que só acha lugar em outro país não traça rota e diz onde fica', async () => {
    geocode.mockResolvedValue([pune]);
    const r = await ask('me leva pro Sky Corporate');
    expect(plan).not.toHaveBeenCalled();
    expect(r.plan).toBeNull();
    expect(r.message).toMatch(/^Não encontrei "Sky Corporate" perto de você\. .* 14000 km, em Pune, Maharashtra, India\./);
  });

  it('perto da fronteira, o país vem do reverse da origem, não de um resultado perto', async () => {
    const neighbor: GeocodeResult = { name: 'Sky Bar', label: 'Rivera', lat: -18.92, lon: -48.28, category: null, distanceM: 5000, countryCode: 'UY' };
    geocode.mockResolvedValue([{ ...pune, countryCode: 'UY' }, neighbor]);
    await ask('me leva pro Sky Corporate');
    expect(countryAt).toHaveBeenCalledWith(UDI);
    expect(plan).not.toHaveBeenCalled();
  });

  it('pedido que cita a cidade do destino segue para a rota', async () => {
    geocode.mockResolvedValue([pune]);
    await expect(ask('me leva pro Sky Corporate Pune')).rejects.toThrow('planejou');
    expect(plan).toHaveBeenCalledWith('u1', expect.objectContaining({ destination: { lat: 18.55, lon: 73.9 } }), null);
  });

  it('cidade depois da vírgula continua no pedido e libera a rota', async () => {
    geocode.mockResolvedValue([pune]);
    await expect(ask('me leva pro Sky Corporate, Pune sem pedágio')).rejects.toThrow('planejou');
    expect(geocode).toHaveBeenCalledWith('Sky Corporate, Pune', UDI, undefined, 10);
  });

  it.each([
    ['me leva pro Ibirapuera, chegar às 18h', 'Ibirapuera'],
    ['me leva pro Ibirapuera, sair às 7h', 'Ibirapuera'],
    ['me leva pra Rua Augusta, 1500', 'Rua Augusta, 1500'],
    ['me leva pro Ibirapuera, sem pedágio', 'Ibirapuera'],
  ])('heurística separa a condição depois da vírgula: %s', async (text, query) => {
    geocode.mockResolvedValue([]);
    await ask(text);
    expect(geocode).toHaveBeenCalledWith(query, UDI, undefined, 10);
  });

  it('destino longe no mesmo país segue para a rota', async () => {
    geocode.mockResolvedValue([{ ...pune, label: 'Guarulhos · São Paulo · Brasil', countryCode: 'BR', distanceM: 500_000 }]);
    await expect(ask('me leva pro Sky Corporate')).rejects.toThrow('planejou');
  });

  it('sem saber o país de origem, segue para a rota', async () => {
    geocode.mockResolvedValue([pune]);
    countryAt.mockResolvedValueOnce(null);
    await expect(ask('me leva pro Sky Corporate')).rejects.toThrow('planejou');
  });
});
