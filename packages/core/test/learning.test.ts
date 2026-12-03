import { describe, expect, it } from 'vitest';
import {
  analyzeTrace,
  buildSegments,
  createNavigator,
  cumulativeDistances,
  brazilNationalCalendar,
  brazilNationalHolidays,
  decodePolyline,
  easterSunday,
  estimateSegment,
  geohash,
  geohashCenter,
  haversine,
  inferKinds,
  learnFromTrip,
  LIVE_HORIZON_MS,
  localTime,
  markVisitedStops,
  matchPlace,
  observe,
  PEAK_LOW_CONFIDENCE,
  PEAK_P90_FACTOR,
  predictEta,
  predictTrips,
  PRIOR_WEIGHTS,
  recordArrival,
  recordRoutine,
  rerouteRequest,
  routeFeatures,
  simulateDrive,
  sliceAlong,
  statKey,
  tradeoffs,
  updatePreferences,
  type Coord,
  type HolidayCalendar,
  type LiveTraffic,
  type Maneuver,
  type Place,
  type Route,
  type StatsMap,
  type TripContext,
  type TripStop,
} from '../src';

const TZ = 'America/Sao_Paulo';
const NO_CTX: TripContext = { rain: false, heavyRain: false, lowVisibility: false, alertsOnRoute: 0 };

/** Rota sintética em linha (com uma curva) a ~12 m/s. */
function makeRoute(id: string, from: Coord, to: Coord, opts: Partial<Route> = {}): Route {
  const n = 80;
  const mid: Coord = [(from[0] + to[0]) / 2 + 0.004, (from[1] + to[1]) / 2];
  const geometry: Coord[] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const [a, b, g] = f < 0.5 ? [from, mid, f * 2] : [mid, to, (f - 0.5) * 2];
    geometry.push([a[0] + (b[0] - a[0]) * g, a[1] + (b[1] - a[1]) * g]);
  }
  const cum = cumulativeDistances(geometry);
  const half = n / 2;
  const m = (type: number, b: number, e: number, street: string): Maneuver => ({
    type,
    instruction: `${type === 15 ? 'Vire à esquerda' : 'Siga'} na ${street}`,
    streetNames: [street],
    distanceM: cum[e]! - cum[b]!,
    durationS: (cum[e]! - cum[b]!) / 12,
    beginIdx: b,
    endIdx: e,
    toll: false,
    highway: false,
  });
  const maneuvers = [m(1, 0, half, 'Rua A'), m(15, half, n, 'Rua B'), { ...m(4, n, n, ''), instruction: 'Você chegou' }];
  const distanceM = cum[n]!;
  return {
    id,
    geometry,
    distanceM,
    baseDurationS: distanceM / 12,
    maneuvers,
    hasToll: false,
    hasHighway: false,
    hasFerry: false,
    highwayShare: 0,
    segments: buildSegments(geometry, maneuvers),
    provider: 'test',
    ...opts,
  };
}

const HOME: Coord = [-46.65, -23.56];
const WORK: Coord = [-46.62, -23.6];

function at(dayOffset: number, hh: number, mm: number): number {
  // 2026-11-02 é segunda-feira; horário de Brasília = UTC-3.
  return Date.UTC(2026, 10, 2 + dayOffset, hh + 3, mm);
}

describe('geo', () => {
  it('decodifica polyline6 e geohash ida e volta', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)[0]).toEqual([-120.2, 38.5]);
    const h = geohash(-23.5614, -46.6559, 7);
    const c = geohashCenter(h);
    expect(haversine(c, [-46.6559, -23.5614])).toBeLessThan(120);
  });

  it('sliceAlong recorta a polyline entre duas distâncias', () => {
    const line: Coord[] = [
      [0, 0],
      [0.001, 0],
      [0.002, 0],
      [0.003, 0],
    ];
    const cum = cumulativeDistances(line);
    const part = sliceAlong(line, cum, cum[1]! / 2, cum[2]! + 1);
    expect(part).toHaveLength(4);
    expect(part[0]![0]).toBeCloseTo(0.0005, 6);
    expect(part[1]).toEqual([0.001, 0]);
    expect(part[2]).toEqual([0.002, 0]);
    expect(part[3]![0]).toBeGreaterThan(0.002);
    expect(sliceAlong(line, cum, -50, cum[3]! + 50)).toEqual(line);
  });

  it('localTime respeita fuso e tipo de dia', () => {
    const lt = localTime(at(1, 8, 15), TZ);
    expect(lt).toMatchObject({ dayType: 'weekday', bin: 16, minuteOfDay: 495, holiday: null });
    expect(lt).toMatchObject({ year: 2026, month: 11, day: 3 });
    expect(localTime(at(5, 10, 0), TZ).dayType).toBe('saturday');
  });
});

describe('feriados', () => {
  const ymd = (d: { year: number; month: number; day: number }) =>
    `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

  it('calcula a Páscoa', () => {
    const cases: [number, string][] = [
      [2024, '2024-03-31'],
      [2025, '2025-04-20'],
      [2026, '2026-04-05'],
      [2027, '2027-03-28'],
      [2038, '2038-04-25'],
      [2285, '2285-03-22'],
    ];
    for (const [year, expected] of cases) expect(ymd(easterSunday(year))).toBe(expected);
  });

  it('lista os feriados nacionais, fixos e móveis', () => {
    const list = brazilNationalHolidays(2026).map((h) => `${ymd(h.date)} ${h.name}`);
    expect(list).toEqual([
      '2026-01-01 Confraternização Universal',
      '2026-02-16 Carnaval',
      '2026-02-17 Carnaval',
      '2026-04-03 Sexta-feira Santa',
      '2026-04-21 Tiradentes',
      '2026-05-01 Dia do Trabalho',
      '2026-06-04 Corpus Christi',
      '2026-09-07 Independência do Brasil',
      '2026-10-12 Nossa Senhora Aparecida',
      '2026-11-02 Finados',
      '2026-11-15 Proclamação da República',
      '2026-11-20 Dia Nacional de Zumbi e da Consciência Negra',
      '2026-12-25 Natal',
    ]);
    // Consciência Negra virou feriado nacional em 2024 (Lei 14.759/2023).
    expect(brazilNationalHolidays(2023).some((h) => h.date.month === 11 && h.date.day === 20)).toBe(false);
  });

  it('localTime trata feriado como domingo, no dia local do fuso', () => {
    // 2026-11-02 (Finados) é segunda.
    const finados = localTime(at(0, 8, 0), TZ);
    expect(finados).toMatchObject({ dow: 1, dayType: 'sunday', holiday: 'Finados' });
    // 23h30 de 01/11 em Brasília já é 02/11 em UTC; ainda não é feriado no fuso local.
    expect(localTime(at(-1, 23, 30), TZ)).toMatchObject({ dayType: 'sunday', holiday: null });
    expect(localTime(at(1, 0, 30), TZ)).toMatchObject({ dayType: 'weekday', holiday: null });
  });

  it('só aplica o calendário brasileiro em fusos do Brasil e aceita calendário próprio', () => {
    expect(localTime(at(0, 8, 0), 'America/New_York').holiday).toBeNull();
    expect(localTime(at(0, 8, 0), 'America/Manaus').holiday).toBe('Finados');
    // Intl aceita o fuso sem diferenciar maiúsculas; o calendário também precisa aceitar.
    expect(localTime(at(0, 8, 0), 'america/sao_paulo')).toMatchObject({ dayType: 'sunday', holiday: 'Finados' });
    expect(localTime(at(0, 8, 0), 'america/new_york').holiday).toBeNull();
    // Ponto de extensão para feriados estaduais e municipais.
    const sp = (d: { month: number; day: number }) => (d.month === 1 && d.day === 25 ? 'Aniversário de São Paulo' : null);
    const lt = localTime(Date.UTC(2027, 0, 25, 11, 0), TZ, sp);
    expect(lt).toMatchObject({ dow: 1, dayType: 'sunday', holiday: 'Aniversário de São Paulo' });
  });
});

describe('segmentos', () => {
  it('cobrem a rota inteira e somam o tempo base', () => {
    const r = makeRoute('r', HOME, WORK);
    const last = r.segments[r.segments.length - 1]!;
    expect(r.segments[0]!.startM).toBe(0);
    expect(last.endM).toBeCloseTo(r.distanceM, 3);
    const sum = r.segments.reduce((a, s) => a + s.baseDurationS, 0);
    expect(sum).toBeCloseTo(r.baseDurationS, 0);
    expect(r.segments.length).toBeGreaterThan(20);
  });

  it('gera chaves iguais para rotas que compartilham a mesma via', () => {
    const a = makeRoute('a', HOME, WORK);
    const b = makeRoute('b', HOME, WORK);
    expect(a.segments.map((s) => s.key)).toEqual(b.segments.map((s) => s.key));
  });
});

describe('rastro → observações', () => {
  it('recupera a duração real de cada trecho a partir do GPS', () => {
    const r = makeRoute('r', HOME, WORK);
    const truth = r.segments.map((s, i) => s.baseDurationS * (i % 3 === 0 ? 2 : 1));
    const samples = [...simulateDrive(r, truth, at(0, 8, 0), 1, 4, mulberry(1))];
    const a = analyzeTrace(r, samples);
    expect(a.reachedEnd).toBe(true);
    expect(a.coverage).toBeGreaterThan(0.95);
    const long = a.observations.filter((o) => r.segments[o.index]!.baseDurationS > 8);
    expect(long.length).toBeGreaterThan(10);
    for (const o of long) expect(Math.abs(o.durationS - truth[o.index]!)).toBeLessThan(3);
  });
});

describe('ETA aprendido', () => {
  it('converge para o trânsito real do horário de pico ao longo das semanas', () => {
    const r = makeRoute('r', HOME, WORK);
    const rnd = mulberry(7);
    const user: StatsMap = new Map();
    const crowd: StatsMap = new Map();
    // Trânsito real: trechos do meio 2,2x mais lentos às 8h; resto 1,3x.
    const truthAt = (i: number) => (i > r.segments.length * 0.4 && i < r.segments.length * 0.7 ? 2.2 : 1.3);
    const errors: number[] = [];
    const baseErrors: number[] = [];
    let day = 0;
    for (let trip = 0; trip < 20; trip++) {
      while (localTime(at(day, 8, 0), TZ).dayType !== 'weekday') day++;
      const depart = at(day, 7 + Math.floor(rnd() * 2), Math.floor(rnd() * 60) % 30 + 30 * Math.floor(rnd() * 2));
      const truth = r.segments.map((s, i) => s.baseDurationS * truthAt(i) * (0.9 + rnd() * 0.2));
      const actual = truth.reduce((a, b) => a + b, 0);
      const pred = predictEta({ route: r, departAt: depart, timeZone: TZ, user, crowd, ctx: NO_CTX });
      errors.push(Math.abs(pred.durationS - actual) / actual);
      baseErrors.push(Math.abs(r.baseDurationS - actual) / actual);
      const trace = analyzeTrace(r, [...simulateDrive(r, truth, depart, 1, 3, rnd)]);
      const learned = learnFromTrip({
        route: r,
        observations: trace.observations,
        departAt: depart,
        timeZone: TZ,
        user,
        crowd,
        ctx: NO_CTX,
        odKey: 'od|home|work',
        actualTotalS: actual,
      });
      for (const [k, v] of learned.user) user.set(k, v);
      for (const [k, v] of learned.crowd) crowd.set(k, v);
      day++;
    }
    const first = errors[0]!;
    const lastFive = errors.slice(-5).reduce((a, b) => a + b, 0) / 5;
    expect(first).toBeCloseTo(baseErrors[0]!, 5);
    expect(first).toBeGreaterThan(0.3);
    expect(lastFive).toBeLessThan(0.06);

    // Confiança sobe; fora do horário aprendido (madrugada de domingo) o modelo não inventa trânsito local.
    const peak = predictEta({ route: r, departAt: at(day, 8, 0), timeZone: TZ, user, crowd, ctx: NO_CTX });
    expect(peak.confidence).toBeGreaterThan(0.6);
    expect(peak.p10S).toBeLessThan(peak.durationS);
    expect(peak.p90S).toBeGreaterThan(peak.durationS);

  });

  it('num feriado de segunda, o ETA de pico segue o padrão de domingo, não o de dia útil', () => {
    const r = makeRoute('r', HOME, WORK);
    const rnd = mulberry(11);
    const user: StatsMap = new Map();
    const crowd: StatsMap = new Map();
    const drive = (depart: number, factor: number) => {
      const truth = r.segments.map((s) => s.baseDurationS * factor * (0.95 + rnd() * 0.1));
      const trace = analyzeTrace(r, [...simulateDrive(r, truth, depart, 1, 3, rnd)]);
      const learned = learnFromTrip({ route: r, observations: trace.observations, departAt: depart, timeZone: TZ, user, crowd, ctx: NO_CTX });
      for (const [k, v] of learned.user) user.set(k, v);
      for (const [k, v] of learned.crowd) crowd.set(k, v);
    };
    // Quatro semanas de janeiro/2027: pico 2x nos dias úteis, trânsito livre aos domingos.
    const jan = (day: number, hh: number) => Date.UTC(2027, 0, day, hh + 3, 0);
    for (let day = 4; day <= 31; day++) {
      const lt = localTime(jan(day, 8), TZ);
      if (lt.dayType === 'weekday') drive(jan(day, 8), 2);
      else if (lt.dayType === 'sunday') drive(jan(day, 8), 1);
    }
    const peak = (epoch: number) => predictEta({ route: r, departAt: epoch, timeZone: TZ, user, crowd, ctx: NO_CTX });
    const carnavalAt = Date.UTC(2027, 1, 8, 11, 0);
    expect(localTime(carnavalAt, TZ)).toMatchObject({ dow: 1, dayType: 'sunday', holiday: 'Carnaval' });
    const monday = peak(Date.UTC(2027, 1, 1, 11, 0));
    const sunday = peak(Date.UTC(2027, 1, 7, 11, 0));
    const carnaval = peak(carnavalAt);
    expect(monday.durationS / r.baseDurationS).toBeGreaterThan(1.8);
    expect(carnaval.durationS).toBeLessThan(monday.durationS * 0.7);
    expect(carnaval.durationS / sunday.durationS).toBeCloseTo(1, 1);
  });

  it('predictEta e learnFromTrip usam o calendário passado (feriado estadual)', () => {
    const r = makeRoute('r', HOME, WORK);
    const rnd = mulberry(23);
    const sp: HolidayCalendar = (d) => brazilNationalCalendar(d) ?? (d.month === 7 && d.day === 9 ? 'Revolução Constitucionalista' : null);
    const user: StatsMap = new Map();
    const crowd: StatsMap = new Map();
    // Junho/2027: pico 2x nos dias úteis, trânsito livre aos domingos.
    const day = (d: number) => Date.UTC(2027, 5, d, 11, 0);
    for (let d = 7; d <= 30; d++) {
      const dt = localTime(day(d), TZ, sp).dayType;
      if (dt === 'saturday') continue;
      const truth = r.segments.map((s) => s.baseDurationS * (dt === 'weekday' ? 2 : 1) * (0.95 + rnd() * 0.1));
      const trace = analyzeTrace(r, [...simulateDrive(r, truth, day(d), 1, 3, rnd)]);
      const learned = learnFromTrip({ route: r, observations: trace.observations, departAt: day(d), timeZone: TZ, user, crowd, ctx: NO_CTX, calendar: sp });
      for (const [k, v] of learned.user) user.set(k, v);
      for (const [k, v] of learned.crowd) crowd.set(k, v);
    }
    // 9/7/2027 é sexta-feira: feriado em SP, dia útil no calendário nacional.
    const july9 = Date.UTC(2027, 6, 9, 11, 0);
    const inSp = predictEta({ route: r, departAt: july9, timeZone: TZ, user, crowd, ctx: NO_CTX, calendar: sp });
    const elsewhere = predictEta({ route: r, departAt: july9, timeZone: TZ, user, crowd, ctx: NO_CTX });
    expect(elsewhere.durationS / r.baseDurationS).toBeGreaterThan(1.7);
    expect(inSp.durationS / r.baseDurationS).toBeLessThan(1.2);

    // A viagem do feriado aprende no bin de domingo só com o calendário de SP.
    const truth = r.segments.map((s) => s.baseDurationS);
    const trace = analyzeTrace(r, [...simulateDrive(r, truth, july9, 1, 3, rnd)]);
    const base = { route: r, observations: trace.observations, departAt: july9, timeZone: TZ, user: new Map(), crowd: new Map(), ctx: NO_CTX };
    const days = (m: StatsMap) => new Set([...m.keys()].filter((k) => k.startsWith('sb|')).map((k) => k.split('|')[2]));
    expect(days(learnFromTrip({ ...base, calendar: sp }).user)).toEqual(new Set(['sunday']));
    expect(days(learnFromTrip(base).user)).toEqual(new Set(['weekday']));
  });

  it('sem viagens de domingo, o ETA de domingo não aplica o pico dos dias úteis', () => {
    const r = makeRoute('r', HOME, WORK);
    const rnd = mulberry(13);
    const user: StatsMap = new Map();
    const crowd: StatsMap = new Map();
    // Quatro semanas só de dias úteis, sempre às 8h, com pico 2x.
    for (let day = 0; day < 28; day++) {
      const depart = at(day, 8, 0);
      if (localTime(depart, TZ).dayType !== 'weekday') continue;
      const truth = r.segments.map((s) => s.baseDurationS * 2 * (0.95 + rnd() * 0.1));
      const trace = analyzeTrace(r, [...simulateDrive(r, truth, depart, 1, 3, rnd)]);
      const learned = learnFromTrip({ route: r, observations: trace.observations, departAt: depart, timeZone: TZ, user, crowd, ctx: NO_CTX });
      for (const [k, v] of learned.user) user.set(k, v);
      for (const [k, v] of learned.crowd) crowd.set(k, v);
    }
    const eta = (epoch: number) => predictEta({ route: r, departAt: epoch, timeZone: TZ, user, crowd, ctx: NO_CTX });
    const sundayAt = at(34, 8, 0);
    expect(localTime(sundayAt, TZ).dayType).toBe('sunday');
    const weekday = eta(at(35, 8, 0));
    const sunday = eta(sundayAt);
    expect(weekday.durationS / r.baseDurationS).toBeGreaterThan(1.8);
    expect(sunday.durationS / r.baseDurationS).toBeLessThan(1.15);
    expect(sunday.confidence).toBeLessThan(weekday.confidence);
  });

  it('sem viagens de sábado, o ETA de sábado encolhe rumo ao domingo, nunca rumo ao dia útil (e vice-versa)', () => {
    const r = makeRoute('r', HOME, WORK);
    const train = (seed: number, factorOf: (d: 'weekday' | 'saturday' | 'sunday') => number | null) => {
      const rnd = mulberry(seed);
      const user: StatsMap = new Map();
      const crowd: StatsMap = new Map();
      // Quatro semanas, sempre às 8h.
      for (let day = 0; day < 28; day++) {
        const depart = at(day, 8, 0);
        const factor = factorOf(localTime(depart, TZ).dayType);
        if (factor === null) continue;
        const truth = r.segments.map((s) => s.baseDurationS * factor * (0.95 + rnd() * 0.1));
        const trace = analyzeTrace(r, [...simulateDrive(r, truth, depart, 1, 3, rnd)]);
        const learned = learnFromTrip({ route: r, observations: trace.observations, departAt: depart, timeZone: TZ, user, crowd, ctx: NO_CTX });
        for (const [k, v] of learned.user) user.set(k, v);
        for (const [k, v] of learned.crowd) crowd.set(k, v);
      }
      return (epoch: number) => predictEta({ route: r, departAt: epoch, timeZone: TZ, user, crowd, ctx: NO_CTX }).durationS;
    };
    const saturdayAt = at(33, 8, 0);
    const sundayAt = at(34, 8, 0);
    expect(localTime(saturdayAt, TZ).dayType).toBe('saturday');
    expect(localTime(sundayAt, TZ).dayType).toBe('sunday');
    const base = r.baseDurationS;

    // Pico 2x nos dias úteis, 1,5x aos domingos, nenhuma viagem de sábado.
    const noSaturday = train(17, (d) => (d === 'weekday' ? 2 : d === 'sunday' ? 1.5 : null));
    const sat = noSaturday(saturdayAt);
    const sun = noSaturday(sundayAt);
    expect(sun / base).toBeGreaterThan(1.4);
    expect(Math.abs(sat - sun)).toBeLessThan(Math.abs(sat - base));
    // O domingo empresta menos peso que o próprio sábado teria: o sábado fica entre o roteador e o domingo.
    expect(sat).toBeLessThan(sun);
    expect(sat / base).toBeLessThan(1.5);

    // Simétrico: sem domingos, o domingo encolhe rumo ao sábado.
    const noSunday = train(19, (d) => (d === 'weekday' ? 2 : d === 'saturday' ? 1.5 : null));
    const sun2 = noSunday(sundayAt);
    const sat2 = noSunday(saturdayAt);
    expect(Math.abs(sun2 - sat2)).toBeLessThan(Math.abs(sun2 - base));
    expect(sun2).toBeLessThan(sat2);
  });

  it('com dados do próprio tipo de dia, o outro dia de fim de semana pesa menos', () => {
    const now = at(5, 12, 0);
    const saturdayOnly: StatsMap = new Map([
      [statKey.segBin('x', 'saturday', 20), observe(undefined, 0.2, now, 3)],
      // Dia útil nunca entra no fim de semana.
      [statKey.segBin('x', 'weekday', 20), observe(undefined, 2, now, 30)],
    ]);
    const withSunday: StatsMap = new Map([...saturdayOnly, [statKey.segBin('x', 'sunday', 20), observe(undefined, 0.8, now, 3)]]);
    const alone = estimateSegment('x', 'saturday', 20, saturdayOnly, new Map(), now);
    const sat = estimateSegment('x', 'saturday', 20, withSunday, new Map(), now);
    // O domingo puxa o sábado para cima, mas com o mesmo peso de dados o sábado continua mais perto dos próprios 0,2.
    expect(sat.mean).toBeGreaterThan(alone.mean);
    expect(sat.mean).toBeLessThan((0.2 + 0.8) / 2);
    // A confiança não sobe com dados de outro tipo de dia.
    expect(sat.userW).toBeCloseTo(alone.userW, 9);
    // Dia útil não tem vizinho de fim de semana.
    const weekdayOnlySunday = estimateSegment('y', 'weekday', 20, new Map([[statKey.segBin('y', 'sunday', 20), observe(undefined, 0.8, now, 30)]]), new Map(), now);
    expect(weekdayOnlySunday.mean).toBe(0);
  });

  it('sem dados no horário, usa a média do trecho no mesmo tipo de dia, somando horários distantes', () => {
    const now = at(0, 12, 0);
    const DAY = 86_400_000;
    const user: StatsMap = new Map([
      // Dia útil: 10h (peso 2, hoje) e 15h (peso 1, há 45 dias, vale metade).
      [statKey.segBin('x', 'weekday', 20), observe(undefined, 0.6, now, 2)],
      [statKey.segBin('x', 'weekday', 30), observe(undefined, 0.2, now - 45 * DAY, 1)],
      // Outro tipo de dia e a média sem tipo de dia não entram.
      [statKey.segBin('x', 'sunday', 10), observe(undefined, 2, now, 5)],
      [statKey.seg('x'), observe(undefined, 2, now, 5)],
    ]);
    const e = estimateSegment('x', 'weekday', 10, user, new Map(), now);
    // Pool: w = 2,5; média = 0,52; variância = 0,0256. Encolhe com k = 3 rumo a (0; 0,05).
    expect(e.mean).toBeCloseTo((2.5 * 0.52) / 5.5, 6);
    expect(e.variance).toBeCloseTo((2.5 * 0.0256 + 3 * 0.05) / 5.5, 6);
    expect(e.userW).toBeCloseTo(0.5 * 2.5, 6);
    expect(e.crowdW).toBe(0);
  });

  it('aprende o efeito da chuva a partir do resíduo das viagens', () => {
    const r = makeRoute('r', HOME, WORK);
    const user: StatsMap = new Map();
    const crowd: StatsMap = new Map();
    const rainy: TripContext = { ...NO_CTX, rain: true };
    for (let d = 0; d < 8; d++) {
      const depart = at(d, 14, 0);
      const actual = r.baseDurationS * 1.35;
      const learned = learnFromTrip({
        route: r,
        observations: [],
        departAt: depart,
        timeZone: TZ,
        user,
        crowd,
        ctx: rainy,
        actualTotalS: actual,
      });
      for (const [k, v] of learned.user) user.set(k, v);
    }
    const dry = predictEta({ route: r, departAt: at(9, 14, 0), timeZone: TZ, user, crowd, ctx: NO_CTX });
    const wet = predictEta({ route: r, departAt: at(9, 14, 0), timeZone: TZ, user, crowd, ctx: rainy });
    expect(wet.durationS / dry.durationS).toBeGreaterThan(1.25);
    expect(wet.factors.some((f) => f.label === 'Chuva')).toBe(true);
  });
});

describe('ETA sem dado de trânsito no pico', () => {
  const r = makeRoute('r', HOME, WORK);
  const eta = (departAt: number, crowd: StatsMap = new Map(), live?: LiveTraffic) =>
    predictEta({ route: r, departAt, timeZone: TZ, user: new Map(), crowd, ctx: NO_CTX, live });
  const spread = (e: ReturnType<typeof predictEta>) => e.p90S / e.durationS;
  // 2026-11-03 é terça-feira, dia útil.
  const PEAK = at(1, 8, 0);
  const OFF_PEAK = at(1, 12, 0);

  it('alarga o p90 na saída em horário de pico quando não há histórico nem ao vivo', () => {
    const peak = eta(PEAK);
    const off = eta(OFF_PEAK);
    expect(peak.confidence).toBe(0);
    expect(peak.durationS).toBeCloseTo(off.durationS, 9);
    expect(peak.p10S).toBeCloseTo(off.p10S, 9);
    expect(spread(peak)).toBeCloseTo(spread(off) * PEAK_P90_FACTOR, 9);
    expect(eta(at(1, 18, 30)).p90S).toBeCloseTo(peak.p90S, 9);
  });

  it('não alarga fora do pico, no fim de semana nem em feriado', () => {
    const off = spread(eta(OFF_PEAK));
    expect(spread(eta(at(1, 6, 30)))).toBeCloseTo(off, 9);
    expect(spread(eta(at(1, 21, 0)))).toBeCloseTo(off, 9);
    // 2026-11-07 é sábado; 2026-11-02 é Finados.
    expect(spread(eta(at(5, 8, 0)))).toBeCloseTo(off, 9);
    expect(spread(eta(at(0, 8, 0)))).toBeCloseTo(off, 9);
  });

  it('não muda a rota com histórico suficiente', () => {
    const crowd: StatsMap = new Map();
    // `t` no horário mais tarde: nenhum dos dois horários decai.
    for (const s of r.segments) {
      for (let bin = 0; bin < 48; bin++) crowd.set(statKey.segBin(s.key, 'weekday', bin), { w: 50, mean: Math.log(1.4), m2: 0.5, t: OFF_PEAK });
    }
    const peak = eta(PEAK, crowd);
    expect(peak.confidence).toBeGreaterThanOrEqual(PEAK_LOW_CONFIDENCE);
    expect(spread(peak)).toBeCloseTo(spread(eta(OFF_PEAK, crowd)), 9);
  });

  const live = (at: number): LiveTraffic => ({
    at,
    segments: new Map(r.segments.map((s) => [s.key, { mean: Math.log(1.5), w: 3, users: 3 }])),
  });

  it('com ao vivo em todos os trechos, só alarga a parte em que a medida já envelheceu', () => {
    const peak = eta(PEAK, new Map(), live(PEAK));
    expect(peak.liveShare).toBeGreaterThan(0.8);
    expect(peak.liveShare).toBeLessThan(1);
    expect(spread(peak) / spread(eta(OFF_PEAK, new Map(), live(OFF_PEAK)))).toBeCloseTo(
      PEAK_P90_FACTOR ** (1 - peak.liveShare),
      9,
    );
    expect(eta(PEAK).liveShare).toBe(0);
  });

  it('o alargamento volta aos poucos quando o ao vivo perde validade', () => {
    // Um trecho só: sem a ponderação pela idade, ele contaria como coberto até o último segundo do horizonte.
    const seg = { ...r.segments[0]!, baseDurationS: 600 };
    const one: Route = { ...r, baseDurationS: 600, segments: [seg] };
    const run = (at: number) =>
      predictEta({ route: one, departAt: PEAK, timeZone: TZ, user: new Map(), crowd: new Map(), ctx: NO_CTX, live: {
        at,
        segments: new Map([[seg.key, { mean: Math.log(2), w: 3, users: 3 }]]),
      } });
    const before = run(PEAK - LIVE_HORIZON_MS + 1000);
    const after = run(PEAK - LIVE_HORIZON_MS);
    expect(before.liveShare).toBeGreaterThan(0);
    expect(after.liveShare).toBe(0);
    expect(before.p90S / after.p90S).toBeCloseTo(1, 3);
  });
});

describe('padrão coletivo por tipo de dia e horário', () => {
  const DAY = 86_400_000;
  const drive = (r: Route, depart: number, factor: number, rnd: () => number) => {
    const truth = r.segments.map((s) => s.baseDurationS * factor * (0.95 + rnd() * 0.1));
    const trace = analyzeTrace(r, [...simulateDrive(r, truth, depart, 1, 3, rnd)]);
    return learnFromTrip({ route: r, observations: trace.observations, departAt: depart, timeZone: TZ, user: new Map(), crowd: new Map(), ctx: NO_CTX });
  };

  it('a viagem soma ao agregado o padrão geral do tipo de dia e da faixa, com a data sem horário', () => {
    const r = makeRoute('r', HOME, WORK);
    const depart = at(1, 8, 10);
    const lt = localTime(depart, TZ);
    const learned = drive(r, depart, 2, mulberry(3));
    const g = learned.crowd.get(statKey.global(lt.dayType, lt.bin));
    expect(g).toBeDefined();
    expect(g!.mean).toBeCloseTo(Math.log(2), 1);
    expect(g!.t % DAY).toBe(0);
    expect(learned.user.get(statKey.global(lt.dayType, lt.bin))!.t % DAY).not.toBe(0);
  });

  it('usuário sem viagens recebe o pico do agregado num trajeto que ninguém fez', () => {
    const rnd = mulberry(5);
    const crowd: StatsMap = new Map();
    // Outros usuários: pico 2x às 8h dos dias úteis em outro trajeto.
    const other = makeRoute('o', HOME, WORK);
    for (let day = 0; day < 14; day++) {
      const depart = at(day, 8, 0);
      if (localTime(depart, TZ).dayType !== 'weekday') continue;
      for (const [k, v] of drive(other, depart, 2, rnd).crowd) crowd.set(k, v);
    }
    const fresh = makeRoute('f', [-46.7, -23.5], [-46.68, -23.53]);
    expect(fresh.segments.some((s) => crowd.has(statKey.seg(s.key)))).toBe(false);
    const peakAt = at(15, 8, 0);
    expect(localTime(peakAt, TZ).dayType).toBe('weekday');
    const eta = (c: StatsMap, departAt: number) => predictEta({ route: fresh, departAt, timeZone: TZ, user: new Map(), crowd: c, ctx: NO_CTX });

    expect(eta(new Map(), peakAt).durationS).toBeCloseTo(fresh.baseDurationS, 6);
    expect(eta(crowd, peakAt).durationS / fresh.baseDurationS).toBeGreaterThan(1.5);
    // O padrão de dia útil não vai para o domingo.
    const sundayAt = at(13, 8, 0);
    expect(localTime(sundayAt, TZ).dayType).toBe('sunday');
    expect(eta(crowd, sundayAt).durationS).toBeCloseTo(fresh.baseDurationS, 6);
  });

  it('encolhe usuário → coletivo → ROOT', () => {
    const now = at(2, 8, 0);
    const crowd: StatsMap = new Map([[statKey.global('weekday', 16), observe(undefined, 0.5, now, 4)]]);
    const user: StatsMap = new Map([[statKey.global('weekday', 16), observe(undefined, 0.1, now, 6)]]);
    const est = (u: StatsMap, c: StatsMap) => estimateSegment('nunca-visto', 'weekday', 16, u, c, now);

    // Sem dado nenhum: ROOT.
    expect(est(new Map(), new Map())).toMatchObject({ mean: 0, userW: 0, crowdW: 0 });
    // Só o agregado: encolhe com k = 6 rumo a ROOT (0; 0,05).
    const crowdOnly = est(new Map(), crowd);
    expect(crowdOnly.mean).toBeCloseTo((4 * 0.5) / 10, 9);
    expect(crowdOnly.variance).toBeCloseTo((6 * 0.05) / 10, 9);
    // Usuário e agregado: o padrão do usuário encolhe com k = 6 rumo ao coletivo.
    expect(est(user, crowd).mean).toBeCloseTo((6 * 0.1 + 6 * 0.2) / 12, 9);
    // Só o usuário: encolhe direto rumo a ROOT.
    expect(est(user, new Map()).mean).toBeCloseTo((6 * 0.1) / 12, 9);
    // O padrão geral não conta como observação do trecho: a confiança não sobe.
    expect(est(user, crowd)).toMatchObject({ userW: 0, crowdW: 0 });
  });
});

describe('preferências', () => {
  it('aprende que o usuário evita pedágio mesmo perdendo alguns minutos', () => {
    const toll = makeRoute('t', HOME, WORK, { hasToll: true });
    const free = makeRoute('f', HOME, WORK);
    const etaOf = (route: Route, s: number) => ({
      route,
      eta: { durationS: s, p10S: s * 0.9, p90S: s * 1.1, baseDurationS: s, confidence: 0, liveShare: 0, factors: [], segmentDurationsS: [] },
      familiarity: 0,
      alerts: 0,
    });
    let w = { ...PRIOR_WEIGHTS };
    for (let i = 0; i < 30; i++) {
      const f = routeFeatures([etaOf(toll, 1500), etaOf(free, 1500 + 60 * (3 + (i % 5)))]);
      w = updatePreferences(w, f, 1);
    }
    const tollTradeoff = tradeoffs(w).find((t) => t.feature === 'toll')!;
    expect(tollTradeoff.minutesPerUnit).toBeGreaterThan(5);
  });
});

describe('rotinas', () => {
  it('identifica casa e trabalho e prevê a ida ao trabalho de manhã', () => {
    let places: Place[] = [
      { id: 'h', lat: HOME[1], lon: HOME[0], name: null, kind: 'other', pinned: false, visits: 0, homeScore: 0, workScore: 0 },
      { id: 'w', lat: WORK[1], lon: WORK[0], name: null, kind: 'other', pinned: false, visits: 0, homeScore: 0, workScore: 0 },
    ];
    let routine;
    for (let d = 0; d < 10; d++) {
      places = places.map((p) =>
        p.id === 'w' ? recordArrival(p, WORK[1], WORK[0], localTime(at(d, 8, 40), TZ)) : recordArrival(p, HOME[1], HOME[0], localTime(at(d, 18, 50), TZ)),
      );
      routine = recordRoutine(routine, { originId: 'h', destId: 'w', dayType: 'weekday' }, localTime(at(d, 8, 0), TZ), at(d, 8, 0));
    }
    places = inferKinds(places);
    expect(places.find((p) => p.id === 'h')!.kind).toBe('home');
    expect(places.find((p) => p.id === 'w')!.kind).toBe('work');
    expect(matchPlace(places, HOME[1] + 0.001, HOME[0])?.id).toBe('h');
    const pred = predictTrips([routine!], 'h', localTime(at(14, 7, 45), TZ), at(14, 7, 45));
    expect(pred[0]?.destId).toBe('w');
    expect(pred[0]!.probability).toBeGreaterThan(0.7);
    expect(predictTrips([routine!], 'h', localTime(at(14, 15, 0), TZ), at(14, 15, 0))).toHaveLength(0);
  });
});

describe('navegação', () => {
  it('anuncia manobras, detecta chegada e desvio', () => {
    const r = makeRoute('r', HOME, WORK);
    const nav = createNavigator(r);
    const said: string[] = [];
    let last;
    for (const fix of simulateDrive(r, r.segments.map((s) => s.baseDurationS), at(0, 9, 0), 1)) {
      last = nav.update(fix);
      if (last.announcement) said.push(last.announcement);
    }
    expect(said[0]).toContain('Siga');
    expect(said.some((s) => s.startsWith('Em ') && s.includes('vire à esquerda'))).toBe(true);
    expect(said.some((s) => s.startsWith('Vire à esquerda'))).toBe(true);
    expect(said[said.length - 1]).toBe('Você chegou ao destino');
    expect(last!.arrived).toBe(true);

    const nav2 = createNavigator(r);
    nav2.update({ t: 1, lat: HOME[1], lon: HOME[0], accuracy: 5 });
    let s;
    for (let i = 0; i < 3; i++) s = nav2.update({ t: 2 + i, lat: HOME[1] + 0.003, lon: HOME[0] - 0.003, accuracy: 5 });
    expect(s!.offRoute).toBe(true);
  });

  it('recálculo mantém paradas pendentes e descarta as visitadas', () => {
    const plan = { destination: { lat: WORK[1], lon: WORK[0] }, destinationName: 'Trabalho' };
    const opts = { avoidTolls: false, avoidHighways: false, avoidFerries: false };
    const posto = { lat: -23.58, lon: -46.64 };
    const farmacia = { lat: -23.59, lon: -46.63 };
    let stops: TripStop[] = [posto, farmacia].map((p) => ({ ...p, visited: false }));

    // Longe das paradas: nada muda e o recálculo ainda passa pelas duas.
    const far = { lat: HOME[1], lon: HOME[0] };
    expect(markVisitedStops(stops, far)).toBe(stops);
    const before = rerouteRequest(plan, far, stops, opts);
    expect(before.origin).toEqual(far);
    expect(before.destination).toEqual(plan.destination);
    expect(before.reroute).toBe(true);
    expect(before.waypoints).toEqual([posto, farmacia]);

    // ~30 m do posto marca como visitado; ~80 m da farmácia ainda não.
    stops = markVisitedStops(stops, { lat: posto.lat + 0.00027, lon: posto.lon });
    stops = markVisitedStops(stops, { lat: farmacia.lat + 0.00072, lon: farmacia.lon });
    expect(stops.map((x) => x.visited)).toEqual([true, false]);
    expect(rerouteRequest(plan, far, stops, opts).waypoints).toEqual([farmacia]);

    // Parada visitada não volta, mesmo longe dela.
    stops = markVisitedStops(stops, far);
    expect(rerouteRequest(plan, far, stops, opts).waypoints).toEqual([farmacia]);
  });

  it('recálculo não volta para parada pulada', () => {
    const plan = { destination: { lat: WORK[1], lon: WORK[0] }, destinationName: 'Trabalho' };
    const opts = { avoidTolls: false, avoidHighways: false, avoidFerries: false };
    const a = { lat: -23.58, lon: -46.64 };
    const b = { lat: -23.59, lon: -46.63 };
    let stops: TripStop[] = [a, b].map((p) => ({ ...p, visited: false }));

    // Passa por B sem passar por A e depois sai da rota.
    stops = markVisitedStops(stops, { lat: b.lat + 0.00027, lon: b.lon });
    const offRoute = { lat: HOME[1], lon: HOME[0] };
    stops = markVisitedStops(stops, offRoute);
    expect(rerouteRequest(plan, offRoute, stops, opts).waypoints).toEqual([]);
  });

  it('recálculo não volta para a última parada pulada', () => {
    const r = makeRoute('r', HOME, WORK);
    const plan = { destination: { lat: WORK[1], lon: WORK[0] }, destinationName: 'Trabalho' };
    const opts = { avoidTolls: false, avoidHighways: false, avoidFerries: false };
    const ll = ([lon, lat]: Coord) => ({ lat, lon });
    const a = ll(r.geometry[20]!);
    const b = ll(r.geometry[60]!);
    let stops: TripStop[] = [a, b].map((p) => ({ ...p, visited: false }));
    const nav = createNavigator(r);

    // Segue a rota, passa por A e nunca chega a menos de 100 m de B.
    let t = 0;
    for (const p of r.geometry.slice(0, 77)) {
      if (haversine(p, [b.lon, b.lat]) < 100) continue;
      const fix = { t: (t += 5000), lat: p[1], lon: p[0], accuracy: 5 };
      stops = markVisitedStops(stops, fix, { alongM: nav.update(fix).alongM, project: nav.project, lastWithin: nav.lastWithin });
      if (t === 5000 * 30) expect(stops.map((s) => s.visited)).toEqual([true, false]);
    }

    // Sai da rota perto do destino: o recálculo vai direto para ele.
    const offRoute = { t: (t += 5000), lat: WORK[1] + 0.002, lon: WORK[0] + 0.002, accuracy: 5 };
    stops = markVisitedStops(stops, offRoute, { alongM: nav.update(offRoute).alongM, project: nav.project, lastWithin: nav.lastWithin });
    expect(rerouteRequest(plan, offRoute, stops, opts).waypoints).toEqual([]);
  });

  it('avanço não marca parada cuja posição a rota cruza antes da passagem dela', () => {
    // Vai 2 km para leste até A, volta 1 km até B (cruzada na ida) e segue 1 km para o norte.
    const [x0, y0] = HOME;
    const east = 0.009813;
    const north = 0.008993;
    const geometry: Coord[] = [];
    for (let i = 0; i <= 40; i++) geometry.push([x0 + (east * 2 * i) / 40, y0]);
    for (let i = 1; i <= 20; i++) geometry.push([x0 + east * (2 - i / 20), y0]);
    for (let i = 1; i <= 20; i++) geometry.push([x0 + east, y0 + (north * i) / 20]);
    const nav = createNavigator({ ...makeRoute('r', HOME, WORK), geometry });
    const a = { lat: y0, lon: x0 + 2 * east };
    const b = { lat: y0, lon: x0 + east };
    let stops: TripStop[] = [a, b].map((p) => ({ ...p, visited: false }));

    // Na ida, uma falha de GPS pula de 200 m antes de B para 150 m depois dele.
    for (const [i, km] of [0, 0.2, 0.4, 0.6, 0.8, 1.15].entries()) {
      const fix = { t: i * 5000, lat: y0, lon: x0 + east * km, accuracy: 5 };
      stops = markVisitedStops(stops, fix, { alongM: nav.update(fix).alongM, project: nav.project, lastWithin: nav.lastWithin });
    }
    expect(stops.map((s) => s.visited)).toEqual([false, false]);
  });

  it('avanço marca duas paradas puladas no mesmo trecho longo', () => {
    // Um único trecho de 2 km para leste, com A a 0,5 km e B a 1,5 km.
    const [x0, y0] = HOME;
    const east = 0.009813;
    const geometry: Coord[] = [HOME, [x0 + 2 * east, y0]];
    const nav = createNavigator({ ...makeRoute('r', HOME, WORK), geometry });
    let stops: TripStop[] = [0.5, 1.5].map((km) => ({ lat: y0, lon: x0 + east * km, visited: false }));

    const fix = { t: 0, lat: y0, lon: x0 + east * 1.8, accuracy: 5 };
    stops = markVisitedStops(stops, fix, { alongM: nav.update(fix).alongM, project: nav.project, lastWithin: nav.lastWithin });
    expect(stops.map((s) => s.visited)).toEqual([true, true]);
  });

  it('avanço não marca parada antes de um retorno curto que volta a ela', () => {
    // Passa pela parada (200 m), faz retorno em U a 340 m, volta a ela (480 m) e termina a 490 m.
    const [x0, y0] = HOME;
    const m = 0.009813 / 1000;
    const geometry: Coord[] = [HOME, [x0 + 340 * m, y0], [x0 + 190 * m, y0]];
    const nav = createNavigator({ ...makeRoute('r', HOME, WORK), geometry });
    let stops: TripStop[] = [{ lat: y0, lon: x0 + 200 * m, visited: false }];

    // Falha de GPS: o fix seguinte já está 120 m depois da parada, antes do retorno.
    const fix = { t: 0, lat: y0, lon: x0 + 320 * m, accuracy: 5 };
    stops = markVisitedStops(stops, fix, { alongM: nav.update(fix).alongM, project: nav.project, lastWithin: nav.lastWithin });
    expect(stops[0]!.visited).toBe(false);
  });
  it('avanço marca parada logo antes de um vértice da rota', () => {
    // No equador, a parada fica a 111 m e o vértice seguinte 40 m depois dela.
    const geometry: Coord[] = [[-0.001, 0], [0.00036, 0], [0.001, 0]];
    const nav = createNavigator({ ...makeRoute('r', HOME, WORK), geometry });
    let stops: TripStop[] = [{ lat: 0, lon: 0, visited: false }];

    // ~60 m depois da parada: já passou do raio de 50 m.
    const fix = { t: 0, lat: 0, lon: 0.00054, accuracy: 5 };
    stops = markVisitedStops(stops, fix, { alongM: nav.update(fix).alongM, project: nav.project, lastWithin: nav.lastWithin });
    expect(stops[0]!.visited).toBe(true);
  });
});

function mulberry(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
