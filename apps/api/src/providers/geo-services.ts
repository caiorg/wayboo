import { geohash, geohashCenter, haversine, NEARBY_M, type LatLon, type StopCategory, type WeatherNow } from '@wayboo/core';
import { config } from '../config';
import { fetchJson, ttlCache } from './http';

// ---------- busca de endereços e POIs (Photon / OSM) ----------

export interface GeocodeResult {
  name: string;
  label: string;
  lat: number;
  lon: number;
  category: string | null;
  /** Distância, em metros, do ponto da busca. Só vem quando a busca tem ponto. */
  distanceM?: number;
  /** Código ISO do país em maiúsculas ("BR"), quando o Photon informa. */
  countryCode?: string;
  /** Bairro, cidade, estado e país: o copiloto confere se o pedido citou onde o lugar fica. */
  area?: string[];
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    city?: string;
    state?: string;
    country?: string;
    countrycode?: string;
    osm_key?: string;
    osm_value?: string;
    type?: string;
  };
}

const geocodeCache = ttlCache<PhotonFeature[]>(10 * 60_000);

/**
 * Endereço de rua ou do prédio, ou o nome do lugar, com cidade e estado. Com ponto de busca, traz a distância;
 * longe dele, a legenda leva o país, para "Sky Corporate" nos EUA não parecer um prédio da cidade.
 */
function toResult(f: PhotonFeature, housenumber?: string, near?: LatLon): GeocodeResult {
  const p = f.properties;
  const street = [p.street, p.housenumber].filter(Boolean).join(', ');
  const area = [p.district, p.city, p.state, p.country].filter((v): v is string => typeof v === 'string' && v !== '');
  const distanceM = near ? Math.round(haversine([near.lon, near.lat], f.geometry.coordinates)) : undefined;
  const place = [p.district, p.city, p.state, distanceM !== undefined && distanceM > NEARBY_M ? p.country : null];
  // Busca por endereço com o número achado: o endereço vira o nome e o prédio vai para a legenda.
  const exact = housenumber !== undefined && p.street && p.housenumber === housenumber;
  const name = exact ? street : p.name || street || p.city || 'Local';
  const label = exact
    ? [p.name !== street ? p.name : null, ...place].filter(Boolean).join(' · ')
    : [p.name && street ? street : null, ...place].filter(Boolean).join(' · ');
  return {
    name,
    label,
    lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0],
    category: p.osm_key && p.osm_value ? `${p.osm_key}:${p.osm_value}` : null,
    ...(distanceM !== undefined && { distanceM }),
    // O Photon não tem contrato: país fora do formato vira desconhecido em vez de derrubar a busca.
    ...(typeof p.countrycode === 'string' && /^[a-z]{2}$/i.test(p.countrycode) && { countryCode: p.countrycode.toUpperCase() }),
    ...(area.length && { area }),
  };
}

export type BBox = [minLon: number, minLat: number, maxLon: number, maxLat: number];

/**
 * Peso da distância no Photon. O padrão (`zoom` 16, `location_bias_scale` 0.2) deixa o texto dominar:
 * "Hospital Santa Clara" perto de Uberlândia trazia Porto Alegre e São Paulo antes do hospital local.
 */
const BIAS = { zoom: '14', location_bias_scale: '0.1' };
/** Meia largura, em graus (~110 km), da região onde a busca procura primeiro. */
const REGION_DEG = 1;
/** Quantos resultados da região vêm antes dos de fora dela. */
const REGION_FIRST = 5;
/**
 * Quanto a busca ampla pode atrasar a resposta depois que a regional trouxe resultados. Sem o teto, a
 * resposta esperaria a mais lenta das duas (até o timeout de 10 s). A ampla que chega depois fica no cache.
 */
const WIDE_GRACE_MS = 500;

async function photon(params: Record<string, string>): Promise<PhotonFeature[]> {
  const key = new URLSearchParams(params).toString();
  const hit = geocodeCache.get(key);
  if (hit) return hit;
  const res = await fetchJson<{ features: PhotonFeature[] }>(`${config.photonUrl}/api/?${key}`);
  geocodeCache.set(key, res.features);
  return res.features;
}

/** Palavras que não distinguem um lugar de outro. */
const STOPWORDS = new Set(['a', 'o', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no']);

/** Palavras da busca que distinguem o lugar, sem o número de porta. Números da rua ("7" em "Rua 7 de Setembro") ficam. */
const queryWords = (q: string) =>
  norm(splitAddress(q)?.street ?? q)
    .split(' ')
    .filter((w) => w && !STOPWORDS.has(w));

/** Cada palavra da busca começa alguma palavra do texto ("av" casa com "avenida"). */
const coversPrefix = (words: string[], text: string) => {
  const tokens = norm(text).split(' ');
  return words.length > 0 && words.every((w) => tokens.some((t) => t.startsWith(w)));
};

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "Rua Augusta, 1500" → rua "Rua Augusta" e número "1500". Usa o último número depois de alguma letra. */
export function splitAddress(q: string): { street: string; housenumber: string } | null {
  const m = /^(.*?\p{L}.*?)[\s,]+(?:n[º°o.]?\s*)?(\d{1,5})\b(\D*)$/iu.exec(q.trim());
  if (!m) return null;
  const street = `${m[1]} ${m[3]}`.replace(/[\s,]+/g, ' ').trim();
  return street ? { street, housenumber: m[2]! } : null;
}

const featureKey = (f: PhotonFeature) => {
  const p = f.properties;
  return norm([p.name, p.street, p.housenumber, p.city].filter(Boolean).join(' '));
};

/** Distância, em metros, abaixo da qual dois resultados com o mesmo nome e endereço são o mesmo lugar. */
const SAME_PLACE_M = 300;

/**
 * Ordem: resultados da região com todas as palavras da busca (até 5), os de fora com todas as palavras, o resto
 * da região e o resto de fora. Assim "Aeroporto de Guarulhos" perto de Uberlândia mostra Guarulhos antes do
 * aeroporto local. Sem repetir o mesmo lugar: o OSM costuma ter o nó e o contorno do prédio. Mesmo nome longe
 * dali (dois postos Shell na cidade) continua como dois resultados.
 */
function merge(q: string, regional: PhotonFeature[], wide: PhotonFeature[], limit: number): PhotonFeature[] {
  const unique = (fs: PhotonFeature[], out: PhotonFeature[] = []) => {
    for (const f of fs) {
      const k = featureKey(f);
      if (!out.some((o) => featureKey(o) === k && haversine(o.geometry.coordinates, f.geometry.coordinates) < SAME_PLACE_M)) out.push(f);
    }
    return out;
  };
  const words = queryWords(q);
  const covers = (f: PhotonFeature) => {
    const p = f.properties;
    return coversPrefix(words, [p.name, p.street, p.district, p.city, p.state].filter(Boolean).join(' '));
  };
  // A cota vale para lugares distintos: duplicatas regionais não abrem espaço para a busca ampla.
  const local = unique(regional);
  const localHit = local.filter(covers);
  const order = [
    ...wide.filter(covers),
    ...local.filter((f) => !covers(f) || localHit.indexOf(f) >= REGION_FIRST),
    ...wide.filter((f) => !covers(f)),
  ];
  return unique(order, localHit.slice(0, REGION_FIRST)).slice(0, limit);
}

/** Algum resultado tem a rua citada na busca. Compara com a busca inteira porque o número pode ser parte do nome ("Rua 7 de Setembro"). */
const hasStreet = (fs: PhotonFeature[], q: string) => {
  const text = ` ${norm(q)} `;
  return fs.some((f) => [f.properties.street, f.properties.name].some((v) => v && norm(v).length > 4 && text.includes(` ${norm(v)} `)));
};

/** Tipo de via: não distingue uma rua da outra. */
const STREET_TYPES = new Set(['rua', 'r', 'avenida', 'av', 'travessa', 'tv', 'alameda', 'al', 'praca', 'estrada', 'rodovia', 'via']);

/** Algum resultado tem o número buscado numa rua com palavra em comum com a buscada ("Av. João Naves" e "Avenida João Naves de Ávila"). */
const numberOnStreet = (fs: PhotonFeature[], address: { street: string; housenumber: string }) => {
  const words = new Set(norm(address.street).split(' ').filter((w) => w.length > 2 && !STREET_TYPES.has(w) && !STOPWORDS.has(w)));
  return fs.some(
    (f) => f.properties.housenumber === address.housenumber && norm(f.properties.street ?? '').split(' ').some((w) => words.has(w)),
  );
};

async function search(q: string, limit: number, near?: { lat: number; lon: number }, osmTag?: string, bbox?: BBox) {
  const base: Record<string, string> = { q, limit: String(limit), lang: 'default' };
  if (osmTag) base.osm_tag = osmTag;
  // Duas casas (~1 km) bastam para o peso da distância e deixam o cache valer enquanto o GPS oscila.
  const biased = near ? { ...base, lat: near.lat.toFixed(2), lon: near.lon.toFixed(2), ...BIAS } : base;
  if (bbox) return photon({ ...biased, bbox: bbox.map((v) => v.toFixed(4)).join(',') });
  if (!near) return photon(base);
  // Região e busca ampla em paralelo: a regional garante o que é perto, a ampla acha destinos distantes.
  const lat = Number(biased.lat);
  const lon = Number(biased.lon);
  const region = [lon - REGION_DEG, lat - REGION_DEG, lon + REGION_DEG, lat + REGION_DEG].map((v) => v.toFixed(2)).join(',');
  const settle = (p: Promise<PhotonFeature[]>) => p.then((v) => ({ v }), (e: unknown) => ({ e }));
  const regionalP = settle(photon({ ...biased, bbox: region }));
  const wideP = settle(photon(biased));
  const regional = await regionalP;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), WIDE_GRACE_MS)));
  const wide = 'v' in regional && regional.v.length ? await Promise.race([wideP, late]) : await wideP;
  clearTimeout(timer);
  if ('e' in regional && wide && 'e' in wide) throw regional.e;
  return merge(q, 'v' in regional ? regional.v : [], wide && 'v' in wide ? wide.v : [], limit);
}

export async function geocode(
  q: string,
  near?: { lat: number; lon: number },
  osmTag?: string,
  limit = 8,
  bbox?: BBox,
): Promise<GeocodeResult[]> {
  const features = await search(q, limit, near, osmTag, bbox);
  const address = splitAddress(q);
  // OSM no Brasil tem poucos números de porta. Sem a rua buscada nem o número nela, busca só a rua.
  if (address && !hasStreet(features, q) && !numberOnStreet(features, address)) {
    const street = await search(address.street, limit, near, osmTag, bbox).catch(() => []);
    if (street.length) {
      return street.map((f) => {
        const r = toResult(f, undefined, near);
        return { ...r, label: [approxNote(address.housenumber), r.label].filter(Boolean).join(' · ') };
      });
    }
  }
  return features.map((f) => toResult(f, address?.housenumber, near));
}

const approxNote = (housenumber: string) => `nº ${housenumber} aproximado`;

/** "nº 300 aproximado" quando o resultado é a rua sem o número buscado; senão null. */
export function approximateNumber(r: GeocodeResult): string | null {
  return /^nº \d+ aproximado/.exec(r.label)?.[0] ?? null;
}


/**
 * Melhor destino para o copiloto. Na região primeiro, prefere o nome com todas as palavras da busca
 * inteiras (com o número pedido antes), depois com as palavras como prefixo ("Av" de "Avenida"); só então
 * tenta os de fora. "Rua Machado de Assis 300" em Uberlândia fica na rua local sem número, não no número
 * exato em São Paulo.
 */
export function bestMatch(q: string, results: GeocodeResult[], origin: { lat: number; lon: number }): GeocodeResult | undefined {
  const address = splitAddress(q);
  const words = queryWords(q);
  const whole = (r: GeocodeResult) => {
    const tokens = norm(`${r.name} ${r.label}`).split(' ');
    return words.every((w) => tokens.includes(w));
  };
  const prefix = (r: GeocodeResult) => coversPrefix(words, `${r.name} ${r.label}`);
  const hasNumber = (r: GeocodeResult) => !!address && norm(r.name).split(' ').includes(address.housenumber);
  const isNear = (r: GeocodeResult) => haversine([origin.lon, origin.lat], [r.lon, r.lat]) <= NEARBY_M;
  for (const g of [results.filter(isNear), results.filter((r) => !isNear(r))]) {
    for (const match of [whole, prefix]) {
      const hit = g.find((r) => match(r) && hasNumber(r)) ?? g.find(match);
      if (hit) return hit;
    }
  }
  return results[0];
}

const countryNames = new Intl.DisplayNames(['pt-BR'], { type: 'region' });

/**
 * O destino escolhido fica em outro país e o pedido não cita onde ele fica: "Sky Corporate" em Uberlândia não
 * pode virar rota para os EUA. Citar o nome inteiro do bairro, da cidade, do estado ou do país, também em
 * português ("London Heathrow Airport", "Sky Corporate, Pune", "Sky Corporate, Estados Unidos"), ou pedir a
 * própria cidade ("Buenos Aires", "Londres"), deixa passar. Parte do nome não conta: "United Bank" não cita
 * "United States", e "Santa" não pede "Santa Maria". Sem saber o país de algum dos dois, deixa passar.
 */
export function foreignForLocalQuery(q: string, hit: GeocodeResult, homeCountry: string | null): boolean {
  if (!homeCountry || !hit.countryCode || hit.countryCode === homeCountry) return false;
  if (hit.category?.startsWith('place:') || hit.category?.startsWith('boundary:')) {
    // O nome vem no idioma local ("London" para "Londres"); só barra quando o pedido é parte do nome ("Sant", "Santa").
    const words = queryWords(q);
    const name = queryWords(hit.name);
    if (!coversPrefix(words, hit.name) || name.every((n) => words.includes(n))) return false;
  }
  const text = ` ${norm(q)} `;
  const places = [...(hit.area ?? []), countryNames.of(hit.countryCode) ?? ''];
  return !places.some((a) => norm(a) !== '' && text.includes(` ${norm(a)} `));
}

const countryCache = ttlCache<string | null>(24 * 60 * 60_000, 5000);

/** País do ponto pelo reverse do Photon. Manda só o centro da célula de ~5 km, não o ponto. Se o Photon falhar, null. */
export async function countryAt(p: LatLon): Promise<string | null> {
  const cell = geohash(p.lat, p.lon, 5);
  const hit = countryCache.get(cell);
  if (hit !== undefined) return hit;
  const [lon, lat] = geohashCenter(cell);
  const r = await reverseGeocode(lat, lon, 3000).catch(() => null);
  if (r) countryCache.set(cell, r.countryCode ?? null);
  return r?.countryCode ?? null;
}

export async function reverseGeocode(lat: number, lon: number, timeoutMs?: number): Promise<GeocodeResult | null> {
  const res = await fetchJson<{ features: PhotonFeature[] }>(
    `${config.photonUrl}/reverse?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&limit=1&lang=default`,
    { timeoutMs },
  );
  return res.features[0] ? toResult(res.features[0]) : null;
}

/** O Photon ranqueia por texto; por isso cada categoria tem vários termos (marcas comuns no Brasil). */
export const STOP_QUERY: Record<StopCategory, { qs: string[]; tag: string; label: string }> = {
  fuel: { qs: ['posto', 'auto posto', 'shell', 'ipiranga', 'petrobras'], tag: 'amenity:fuel', label: 'Posto de combustível' },
  food: { qs: ['restaurante', 'lanchonete'], tag: 'amenity:restaurant', label: 'Restaurante' },
  coffee: { qs: ['café', 'padaria', 'starbucks'], tag: 'amenity:cafe', label: 'Café' },
  pharmacy: { qs: ['farmácia', 'drogaria', 'droga raia', 'drogasil'], tag: 'amenity:pharmacy', label: 'Farmácia' },
  parking: { qs: ['estacionamento', 'estapar'], tag: 'amenity:parking', label: 'Estacionamento' },
  ev_charging: { qs: ['eletroposto', 'carregador', 'charging'], tag: 'amenity:charging_station', label: 'Eletroposto' },
  atm: { qs: ['banco 24 horas', 'caixa eletrônico', 'atm'], tag: 'amenity:atm', label: 'Caixa eletrônico' },
  supermarket: { qs: ['supermercado', 'mercado', 'carrefour', 'pão de açúcar'], tag: 'shop:supermarket', label: 'Supermercado' },
};

// ---------- clima atual (Open-Meteo) ----------

const weatherCache = ttlCache<WeatherNow | null>(10 * 60_000);

const WMO: Record<number, string> = {
  0: 'Céu limpo',
  1: 'Poucas nuvens',
  2: 'Parcialmente nublado',
  3: 'Nublado',
  45: 'Neblina',
  48: 'Neblina com geada',
  51: 'Garoa fraca',
  53: 'Garoa',
  55: 'Garoa forte',
  61: 'Chuva fraca',
  63: 'Chuva',
  65: 'Chuva forte',
  80: 'Pancadas de chuva',
  81: 'Pancadas fortes',
  82: 'Temporal',
  95: 'Tempestade',
  96: 'Tempestade com granizo',
  99: 'Tempestade com granizo',
};

export async function currentWeather(lat: number, lon: number): Promise<WeatherNow | null> {
  const key = geohash(lat, lon, 5);
  const cached = weatherCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const res = await fetchJson<{ current: { precipitation: number; weather_code: number; visibility?: number } }>(
      `${config.openMeteoUrl}/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=precipitation,weather_code,visibility`,
      { timeoutMs: 4000 },
    );
    const w: WeatherNow = {
      precipitationMm: res.current.precipitation,
      weatherCode: res.current.weather_code,
      visibilityM: res.current.visibility ?? null,
      description: WMO[res.current.weather_code] ?? 'Tempo instável',
    };
    weatherCache.set(key, w);
    return w;
  } catch {
    // Clima é contexto opcional: sem ele o ETA segue sem o fator.
    weatherCache.set(key, null);
    return null;
  }
}

export function weatherFlags(w: WeatherNow | null) {
  if (!w) return { rain: false, heavyRain: false, lowVisibility: false };
  const heavyCodes = [65, 82, 95, 96, 99];
  const rainCodes = [53, 55, 61, 63, 80, 81, ...heavyCodes];
  return {
    rain: w.precipitationMm >= 0.2 || rainCodes.includes(w.weatherCode),
    heavyRain: w.precipitationMm >= 4 || heavyCodes.includes(w.weatherCode),
    lowVisibility: (w.visibilityM !== null && w.visibilityM < 800) || w.weatherCode === 45 || w.weatherCode === 48,
  };
}
