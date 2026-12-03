import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  approximateNumber,
  bestMatch,
  countryAt,
  foreignForLocalQuery,
  geocode,
  splitAddress,
  type GeocodeResult,
} from '../src/providers/geo-services';

type Props = {
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  state?: string;
  country?: string;
  countrycode?: string;
  osm_key?: string;
  osm_value?: string;
};
const feature = (lon: number, lat: number, properties: Props) => ({ geometry: { coordinates: [lon, lat] }, properties });

const UDI = { lat: -18.9186, lon: -48.2772 };
const local = feature(-48.28, -18.92, { name: 'Rodoviária de Uberlândia', city: 'Uberlândia' });
const far = feature(-47.5, -18.75, { name: 'Rodoviária', city: 'Monte Carmelo' });
const poa = feature(-51.2, -30.0, { name: 'Rodoviária', city: 'Porto Alegre' });

/** Responde ao Photon conforme a URL: `regional` quando a busca tem `bbox`, `wide` sem ele. */
function photon(handler: (p: URLSearchParams) => { features: unknown[] } | Error) {
  const fn = vi.fn(async (input: string | URL | Request) => {
    const params = new URL(String(input)).searchParams;
    const body = handler(params);
    if (body instanceof Error) return new Response('falhou', { status: 503 });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
const urls = (fn: ReturnType<typeof photon>) => fn.mock.calls.map((c) => new URL(String(c[0])).searchParams);

afterEach(() => vi.unstubAllGlobals());

describe('geocode', () => {
  it('com ponto, busca a região e a área ampla em paralelo e põe a região primeiro', async () => {
    const fn = photon((p) => ({ features: p.has('bbox') ? [local, far] : [poa, local] }));
    const r = await geocode('rodoviaria a', UDI);
    expect(r.map((x) => x.label)).toEqual(['Uberlândia', 'Monte Carmelo', 'Porto Alegre']);
    const [regional, wide] = urls(fn);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(regional!.get('bbox')).toBe('-49.28,-19.92,-47.28,-17.92');
    expect(wide!.has('bbox')).toBe(false);
    // Peso maior para a distância e ponto arredondado a ~1 km nas duas.
    for (const p of [regional!, wide!]) {
      expect([p.get('lat'), p.get('lon'), p.get('zoom'), p.get('location_bias_scale')]).toEqual(['-18.92', '-48.28', '14', '0.1']);
    }
  });

  it('o GPS oscilando dentro de ~1 km reaproveita o cache', async () => {
    const fn = photon(() => ({ features: [local] }));
    await geocode('rodoviaria b', UDI);
    await geocode('rodoviaria b', { lat: UDI.lat + 0.001, lon: UDI.lon - 0.001 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('se uma das buscas falha, usa a outra', async () => {
    photon((p) => (p.has('bbox') ? new Error() : { features: [poa] }));
    expect((await geocode('rodoviaria c', UDI)).map((x) => x.label)).toEqual(['Porto Alegre']);
  });

  it('se as duas falham, repassa o erro', async () => {
    photon(() => new Error());
    await expect(geocode('rodoviaria d', UDI)).rejects.toThrow(/503/);
  });

  it('sem ponto faz uma chamada só, sem peso de distância', async () => {
    const fn = photon(() => ({ features: [poa] }));
    await geocode('rodoviaria e');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(urls(fn)[0]!.has('lat')).toBe(false);
  });

  it('não repete o mesmo lugar vindo das duas buscas', async () => {
    const outline = feature(-48.281, -18.921, { name: 'Rodoviária de Uberlândia', city: 'Uberlândia' });
    photon(() => ({ features: [local, outline] }));
    expect(await geocode('rodoviaria f', UDI)).toHaveLength(1);
  });

  it('mantém lugares com o mesmo nome em pontos diferentes da cidade', async () => {
    const shell = (lon: number) => feature(lon, -18.92, { name: 'Shell', city: 'Uberlândia' });
    photon(() => ({ features: [shell(-48.28), shell(-48.24)] }));
    expect(await geocode('shell g', UDI)).toHaveLength(2);
  });

  it('com limite 10, resultados da busca ampla sobram depois de 5 da região', async () => {
    const regional = [0, 1, 2, 3, 4, 5].map((i) => feature(-48.28 + i * 0.01, -18.92, { name: `Rodoviária ${i}`, city: 'Uberlândia' }));
    photon((p) => ({ features: p.has('bbox') ? regional : [poa] }));
    const r = await geocode('rodoviaria', UDI, undefined, 10);
    expect(r.map((x) => x.label)).toEqual([...Array(5).fill('Uberlândia'), 'Porto Alegre', 'Uberlândia']);
  });

  it('resultado de fora com todas as palavras vem antes do local parcial', async () => {
    const udi = feature(-48.22, -18.88, { name: 'Aeroporto de Uberlândia', city: 'Uberlândia' });
    const gru = feature(-46.47, -23.43, { name: 'Aeroporto Internacional de Guarulhos', city: 'Guarulhos' });
    photon((p) => ({ features: p.has('bbox') ? [udi] : [gru, udi] }));
    const r = await geocode('Aeroporto de Guarulhos', UDI);
    expect(r.map((x) => x.name)).toEqual(['Aeroporto Internacional de Guarulhos', 'Aeroporto de Uberlândia']);
  });

  it('não espera a busca ampla lenta quando a regional já trouxe resultados', async () => {
    const fn = vi.fn(async (input: string | URL | Request) => {
      const regional = new URL(String(input)).searchParams.has('bbox');
      if (!regional) await new Promise((r) => setTimeout(r, 3000));
      return new Response(JSON.stringify({ features: regional ? [local] : [poa] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fn);
    const t = Date.now();
    const r = await geocode('rodoviaria j', UDI);
    expect(Date.now() - t).toBeLessThan(1500);
    expect(r.map((x) => x.label)).toEqual(['Uberlândia']);
  });

  it('sem resultado regional, espera a busca ampla', async () => {
    const fn = vi.fn(async (input: string | URL | Request) => {
      const regional = new URL(String(input)).searchParams.has('bbox');
      if (!regional) await new Promise((r) => setTimeout(r, 800));
      return new Response(JSON.stringify({ features: regional ? [] : [poa] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fn);
    expect((await geocode('rodoviaria k', UDI)).map((x) => x.label)).toEqual(['Porto Alegre']);
  });

  it('endereço com o número achado mostra o endereço como nome', async () => {
    const ufu = feature(-48.26, -18.92, { name: '3D', street: 'Avenida João Naves de Ávila', housenumber: '2121', city: 'Uberlândia' });
    photon(() => ({ features: [ufu] }));
    const [r] = await geocode('Avenida João Naves de Ávila, 2121', UDI);
    expect(r).toMatchObject({ name: 'Avenida João Naves de Ávila, 2121', label: '3D · Uberlândia' });
  });

  it('endereço sem o número nem a rua no OSM busca só a rua e avisa que o número é aproximado', async () => {
    const street = feature(-48.28, -18.92, { name: 'Rua Machado de Assis', city: 'Uberlândia', osm_key: 'highway' });
    const fn = photon((p) => ({ features: p.get('q') === 'Rua Machado de Assis' ? [street] : [poa] }));
    const r = await geocode('Rua Machado de Assis, 300', UDI);
    expect(r[0]).toMatchObject({ name: 'Rua Machado de Assis', label: 'nº 300 aproximado · Uberlândia' });
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('o mesmo número em outra rua não impede a busca pela rua pedida', async () => {
    const other = feature(-48.27, -18.91, { name: 'Loja', street: 'Avenida Brasil', housenumber: '300', city: 'Uberlândia' });
    const street = feature(-48.28, -18.92, { name: 'Rua Tiradentes', city: 'Uberlândia', osm_key: 'highway' });
    const fn = photon((p) => ({ features: p.get('q') === 'Rua Tiradentes' ? [street] : [other] }));
    const [r] = await geocode('Rua Tiradentes 300', UDI);
    expect(r).toMatchObject({ name: 'Rua Tiradentes', label: 'nº 300 aproximado · Uberlândia' });
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('o número na mesma rua escrita abreviada dispensa a busca extra', async () => {
    const ufu = feature(-48.26, -18.92, { name: '3D', street: 'Avenida João Naves de Ávila', housenumber: '2121', city: 'Uberlândia' });
    const fn = photon(() => ({ features: [ufu] }));
    const [r] = await geocode('Av. João Naves 2121', UDI);
    expect(r!.name).toBe('Avenida João Naves de Ávila, 2121');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('duplicatas regionais não tiram lugar distinto da cota da região', async () => {
    const a = feature(-48.28, -18.92, { name: 'A', city: 'Uberlândia' });
    const aOutline = feature(-48.2805, -18.9205, { name: 'A', city: 'Uberlândia' });
    const others = ['B', 'C', 'D', 'E'].map((n, i) => feature(-48.27 + i * 0.01, -18.92, { name: n, city: 'Uberlândia' }));
    const wide = Array.from({ length: 10 }, (_, i) => feature(-51 - i, -30, { name: `Longe ${i}`, city: 'Porto Alegre' }));
    photon((p) => ({ features: p.has('bbox') ? [a, aOutline, ...others] : wide }));
    const r = await geocode('rodoviaria i', UDI, undefined, 10);
    expect(r.slice(0, 5).map((x) => x.name)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('com ponto, traz a distância e põe o país na legenda só de quem está longe', async () => {
    const udi = feature(-48.28, -18.92, { name: 'Center Shopping', city: 'Uberlândia', country: 'Brasil', countrycode: 'br' });
    const us = feature(-97.74, 30.27, { name: 'Sky Corporate', city: 'Austin', state: 'Texas', country: 'United States', countrycode: 'us' });
    photon((p) => ({ features: p.has('bbox') ? [udi] : [us] }));
    const r = await geocode('shopping l', UDI);
    expect(r[0]).toMatchObject({ name: 'Center Shopping', label: 'Uberlândia', countryCode: 'BR', area: ['Uberlândia', 'Brasil'] });
    expect(r[0]!.distanceM).toBeLessThan(1000);
    expect(r[1]).toMatchObject({ label: 'Austin · Texas · United States', countryCode: 'US' });
    expect(r[1]!.distanceM).toBeGreaterThan(7_000_000);
  });

  it('sem ponto, não traz distância', async () => {
    photon(() => ({ features: [poa] }));
    expect((await geocode('rodoviaria m'))[0]).not.toHaveProperty('distanceM');
  });

  it('não refaz a busca quando a rua já veio, mesmo sem o número', async () => {
    const street = feature(-48.28, -18.92, { name: 'Rua 7 de Setembro', city: 'Uberlândia', osm_key: 'highway' });
    const fn = photon(() => ({ features: [street] }));
    await geocode('Rua 7 de Setembro 120', UDI);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('splitAddress', () => {
  it.each([
    ['Rua Augusta, 1500', { street: 'Rua Augusta', housenumber: '1500' }],
    ['Rua Augusta nº 1500', { street: 'Rua Augusta', housenumber: '1500' }],
    ['Rua 7 de Setembro 120', { street: 'Rua 7 de Setembro', housenumber: '120' }],
    ['Rua Halfeld 500 Juiz de Fora', { street: 'Rua Halfeld Juiz de Fora', housenumber: '500' }],
    ['Shopping Iguatemi', null],
    ['123', null],
  ])('%s', (q, expected) => expect(splitAddress(q)).toEqual(expected));
});

describe('bestMatch', () => {
  const r = (name: string, label: string, lat: number, lon: number): GeocodeResult => ({ name, label, lat, lon, category: null });
  const localStreet = r('Rua Machado de Assis', 'Uberlândia', -18.92, -48.28);
  const sp = r('Rua Machado de Assis, 300', 'São Paulo', -23.55, -46.63);
  const exact = r('Rua Machado de Assis, 300', 'Uberlândia', -18.91, -48.27);
  const plaque = r('Placa Poema Machado de Assis', 'Uberlândia', -18.92, -48.28);

  it('prefere o número exato na região', () => {
    expect(bestMatch('Rua Machado de Assis 300', [plaque, localStreet, exact, sp], UDI)).toBe(exact);
  });

  it('prefere a rua local sem número ao número exato em outra cidade', () => {
    expect(bestMatch('Rua Machado de Assis 300', [plaque, sp, localStreet], UDI)).toBe(localStreet);
  });

  it('pula resultado que não tem todas as palavras da busca', () => {
    const other = r('Hospital Santa Genoveva', 'Uberlândia', -18.92, -48.28);
    const hit = r('Hospital e Maternidade Santa Clara', 'Uberlândia', -18.92, -48.28);
    expect(bestMatch('Hospital Santa Clara', [other, hit], UDI)).toBe(hit);
  });

  it('prefere palavras inteiras a prefixos', () => {
    const partial = r('Hospital Santa Claraval', 'Uberlândia', -18.92, -48.28);
    const hit = r('Hospital Santa Clara', 'Uberlândia', -18.92, -48.28);
    expect(bestMatch('Hospital Santa Clara', [partial, hit], UDI)).toBe(hit);
  });

  it('aceita abreviação como prefixo quando não há palavra inteira', () => {
    const av = r('Avenida Paulista', 'São Paulo', -18.92, -48.28);
    expect(bestMatch('Av Paulista', [localStreet, av], UDI)).toBe(av);
  });

  it('o número que faz parte do nome da rua conta', () => {
    const wrong = r('Rua 15 de Setembro, 120', 'Uberlândia', -18.92, -48.28);
    const right = r('Rua 7 de Setembro, 120', 'Uberlândia', -18.92, -48.28);
    expect(bestMatch('Rua 7 de Setembro 120', [wrong, right], UDI)).toBe(right);
  });

  it('sem nenhum resultado com as palavras, fica com o primeiro', () => {
    expect(bestMatch('Rodoviária', [localStreet, sp], UDI)).toBe(localStreet);
    expect(bestMatch('Rodoviária', [], UDI)).toBeUndefined();
  });
});

describe('approximateNumber', () => {
  const r = (label: string): GeocodeResult => ({ name: 'Rua X', label, lat: 0, lon: 0, category: null });
  it('lê o aviso do fallback e ignora o resto', () => {
    expect(approximateNumber(r('nº 300 aproximado · Uberlândia'))).toBe('nº 300 aproximado');
    expect(approximateNumber(r('Uberlândia'))).toBeNull();
  });
});

describe('foreignForLocalQuery', () => {
  const sky: GeocodeResult = {
    name: 'Sky Corporate',
    label: 'Austin · Texas · United States',
    lat: 30.27,
    lon: -97.74,
    category: 'building:commercial',
    countryCode: 'US',
    area: ['Austin', 'Texas', 'United States'],
  };

  it('pedido só com o nome do lugar e destino em outro país', () => {
    expect(foreignForLocalQuery('Sky Corporate', sky, 'BR')).toBe(true);
  });

  it('pedido que cita a cidade ou o país do destino passa', () => {
    expect(foreignForLocalQuery('Sky Corporate Austin', sky, 'BR')).toBe(false);
    expect(foreignForLocalQuery('Sky Corporate Texas', sky, 'BR')).toBe(false);
  });

  it('cidade que também está no nome do lugar conta como citada', () => {
    const lhr: GeocodeResult = { ...sky, name: 'London Heathrow Airport', label: 'London · England · United Kingdom', area: ['London', 'England', 'United Kingdom'], countryCode: 'GB' };
    expect(foreignForLocalQuery('London Heathrow Airport', lhr, 'BR')).toBe(false);
  });

  it('parte do nome do país não conta como lugar citado', () => {
    expect(foreignForLocalQuery('United Bank', sky, 'BR')).toBe(true);
    expect(foreignForLocalQuery('Sky Corporate, Texas', sky, 'BR')).toBe(false);
  });

  it('país fora do formato vira desconhecido', async () => {
    photon(() => ({ features: [feature(-48.28, -18.92, { name: 'X', countrycode: 7 as never })] }));
    expect((await geocode('xis n', UDI))[0]).not.toHaveProperty('countryCode');
  });

  it('palavra da rua não conta como lugar citado', () => {
    const onStreet: GeocodeResult = { ...sky, label: 'Corporate Avenue · Austin · Texas · United States' };
    expect(foreignForLocalQuery('Sky Corporate', onStreet, 'BR')).toBe(true);
  });

  it('destino no mesmo país passa, mesmo longe', () => {
    expect(foreignForLocalQuery('Sky Corporate', { ...sky, countryCode: 'BR' }, 'BR')).toBe(false);
  });

  it('cidade ou país pedido pelo nome passa', () => {
    const ba: GeocodeResult = { ...sky, name: 'Buenos Aires', label: 'Argentina', category: 'place:city', countryCode: 'AR' };
    expect(foreignForLocalQuery('Buenos Aires', ba, 'BR')).toBe(false);
  });

  it('cidade pedida pelo nome em português passa', () => {
    const london: GeocodeResult = { ...sky, name: 'London', label: 'England · United Kingdom', category: 'place:city', countryCode: 'GB' };
    expect(foreignForLocalQuery('Londres', london, 'BR')).toBe(false);
  });

  it('pedido que é só parte do nome da cidade não passa', () => {
    const sm: GeocodeResult = { ...sky, name: 'Santa Maria', label: 'Bulacan · Philippines', category: 'place:town', countryCode: 'PH', area: ['Bulacan', 'Philippines'] };
    expect(foreignForLocalQuery('Santa', sm, 'BR')).toBe(true);
    expect(foreignForLocalQuery('Sant', sm, 'BR')).toBe(true);
    expect(foreignForLocalQuery('Santa Maria', sm, 'BR')).toBe(false);
  });

  it('país citado em português passa', () => {
    expect(foreignForLocalQuery('Sky Corporate, Estados Unidos', sky, 'BR')).toBe(false);
  });

  it('sem o país de origem ou do destino, passa', () => {
    expect(foreignForLocalQuery('Sky Corporate', sky, null)).toBe(false);
    expect(foreignForLocalQuery('Sky Corporate', { ...sky, countryCode: undefined }, 'BR')).toBe(false);
  });
});

describe('countryAt', () => {
  it('lê o país pelo reverse e guarda por célula', async () => {
    const fn = photon(() => ({ features: [feature(-48.28, -18.92, { name: 'Uberlândia', countrycode: 'br' })] }));
    expect(await countryAt(UDI)).toBe('BR');
    expect(await countryAt({ lat: UDI.lat + 0.01, lon: UDI.lon })).toBe('BR');
    expect(fn).toHaveBeenCalledTimes(1);
    // Só o centro da célula sai para o Photon, não o ponto do usuário.
    expect(urls(fn)[0]!.get('lat')).not.toBe(UDI.lat.toFixed(6));
  });

  it('com o Photon fora, devolve null', async () => {
    photon(() => new Error());
    expect(await countryAt({ lat: 10, lon: 10 })).toBeNull();
  });
});
