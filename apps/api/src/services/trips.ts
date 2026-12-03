import { randomUUID } from 'node:crypto';
import {
  analyzeTrace,
  haversine,
  inferKinds,
  learnFromTrip,
  LIVE_WINDOW_MS,
  liveObservations,
  localTime,
  matchPlace,
  recordArrival,
  recordDeparture,
  recordRoutine,
  statKey,
  updatePreferences,
  type FinishTripResponse,
  type Place,
  type TraceSample,
  type TripContext,
} from '@wayboo/core';
import { liveWindowMs } from '../admin/settings';
import {
  CROWD,
  db,
  getPlaces,
  getPlan,
  getPrefs,
  getRoutines,
  getSamples,
  getShareCrowd,
  insertSamples,
  lastSampleT,
  loadStats,
  newPlace,
  saveLiveObservations,
  saveRoutine,
  savePrefs,
  saveStats,
  transaction,
  upsertPlace,
} from '../db';
import { regionalCalendar } from '../holidays';
import { HttpError } from '../providers/http';

type Row = Record<string, string | number | null>;

function ownTrip(userId: string, tripId: string): Row {
  const t = db.prepare('SELECT * FROM trips WHERE id = ? AND user_id = ?').get(tripId, userId) as Row | undefined;
  if (!t) throw new HttpError(404, 'Viagem não encontrada');
  return t;
}

/**
 * Início da etapa no relógio do aparelho, o mesmo de `samples.t`, para separar as amostras sem misturar com o relógio
 * do servidor. Etapa sem `device_started_at` (gravada por uma versão anterior da API) converte o horário do servidor
 * pela defasagem `offset` da viagem. Viagem iniciada sem o `t` do app fica toda no relógio do servidor.
 */
const legStart = (leg: Row, offset: number | undefined) => Number(leg.device_started_at ?? Number(leg.started_at) + (offset ?? 0));

/**
 * Etapas da viagem em ordem e o início de cada uma, que nunca volta antes do da anterior: janelas não se invertem.
 * A primeira não tem limite inferior: o app só coleta amostras depois do início, e um `t` de início adiantado em
 * relação às amostras não pode descartá-las nem empurrar o início dos recálculos.
 */
function tripLegs(tripId: string): { legs: Row[]; starts: number[]; offset: number | undefined } {
  const legs = db.prepare('SELECT * FROM trip_legs WHERE trip_id = ? ORDER BY seq').all(tripId) as Row[];
  const offset = clockOffset(tripId);
  let prev = -Infinity;
  return { legs, starts: legs.map((l, i) => (prev = i === 0 ? -Infinity : Math.max(prev, legStart(l, offset)))), offset };
}

/** Folga do início de uma etapa além da hora estimada do aparelho: um `t` absurdo não esvazia a etapa nem trava as seguintes. */
const LEG_START_SLACK_MS = 5 * 60_000;

/**
 * Quanto o relógio do aparelho estava à frente do servidor, medido no início da viagem. A primeira etapa marca o
 * pedido; as seguintes marcam o fix que saiu da rota, anterior ao pedido. Desconhecida sem o `t` do app.
 */
function clockOffset(tripId: string): number | undefined {
  const first = db.prepare('SELECT started_at, device_started_at FROM trip_legs WHERE trip_id = ? AND seq = 0').get(tripId) as Row | undefined;
  return first?.device_started_at == null ? undefined : Number(first.device_started_at) - Number(first.started_at);
}

export function startTrip(userId: string, planId: string, routeIndex: number, timeZone: string, deviceT?: number): { tripId: string } {
  const plan = getPlan(userId, planId);
  if (!plan) throw new HttpError(404, 'Plano não encontrado ou expirado');
  const chosen = plan.routes[routeIndex];
  if (!chosen) throw new HttpError(400, 'Rota inválida');

  const tripId = randomUUID();
  const now = Date.now();
  transaction(() => {
    db.prepare(
      `INSERT INTO trips (id, user_id, plan_id, route_index, time_zone, started_at, predicted_s, base_s, distance_m, origin_place, dest_place, ctx, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
    ).run(
      tripId,
      userId,
      planId,
      routeIndex,
      timeZone,
      now,
      chosen.eta.durationS,
      chosen.eta.baseDurationS,
      chosen.route.distanceM,
      plan.originPlace?.id ?? null,
      plan.destinationPlace?.id ?? null,
      JSON.stringify({ ...plan.context, weather: undefined }),
    );
    db.prepare('INSERT INTO trip_legs (trip_id, seq, started_at, device_started_at, plan_id, route_index) VALUES (?, 0, ?, ?, ?, ?)').run(
      tripId,
      now,
      deviceT ?? null,
      planId,
      routeIndex,
    );

    // A escolha entre alternativas é o sinal de preferência mais direto.
    if (plan.routes.length > 1) {
      const prefs = getPrefs(userId);
      const weights = updatePreferences(prefs.weights, plan.routes.map((r) => r.features), routeIndex);
      savePrefs(userId, weights, prefs.updates + 1);
    }
  });
  return { tripId };
}

export function addSamples(userId: string, tripId: string, samples: TraceSample[]): { stored: number } {
  const trip = ownTrip(userId, tripId);
  if (trip.status !== 'active') throw new HttpError(409, 'Viagem já encerrada');
  const prevLastT = transaction(() => {
    const prev = lastSampleT(tripId);
    insertSamples(tripId, samples);
    return prev;
  });
  const batchLastT = Math.max(...samples.map((s) => s.t));
  // Um lote que não avança o rastro é reenvio ou atraso: medir de novo daria um instante recente a uma
  // medida antiga, porque a idade é calculada a partir da chegada.
  if (batchLastT > prevLastT && getShareCrowd(userId)) {
    // O ao vivo é melhor esforço: uma falha aqui não pode recusar as amostras, que o app reenviaria.
    try {
      recordLiveTraffic(userId, tripId, prevLastT, batchLastT);
    } catch (e) {
      console.error('Falha ao medir o trânsito ao vivo', e);
    }
  }
  return { stored: samples.length };
}

/** Folga antes da janela ao vivo, para o primeiro trecho da janela ter a amostra de entrada. */
const LIVE_LOOKBACK_MS = LIVE_WINDOW_MS + 5 * 60_000;

/**
 * Mede os trechos que o usuário (com opt-in) terminou nos últimos 15 min na etapa atual da viagem
 * e grava no trânsito ao vivo. Roda a cada envio de amostras, que o app faz a cada 15 s.
 * `lastT` é a amostra mais recente do lote, no relógio do aparelho, e é maior que `prevLastT`, a mais recente
 * dos lotes anteriores. Uma amostra com horário absurdo no futuro faz a viagem parar de contribuir, sem gravar
 * medida errada. Só entram os trechos terminados depois de `prevLastT`: os outros já foram medidos com o lote
 * anterior, e medir de novo com um lote atrasado daria a eles um instante mais recente.
 */
function recordLiveTraffic(userId: string, tripId: string, prevLastT: number, lastT: number, now = Date.now()): void {
  const { legs, starts, offset } = tripLegs(tripId);
  const leg = legs.at(-1);
  if (!leg) return;
  const route = getPlan(userId, String(leg.plan_id))?.routes[Number(leg.route_index)]?.route;
  if (!route) return;
  const samples = getSamples(tripId, Math.max(starts.at(-1)! - 5000, lastT - LIVE_LOOKBACK_MS)).filter((s) => s.t <= lastT);
  const fresh = analyzeTrace(route, samples).observations.filter((o) => o.enteredAt + o.durationS * 1000 > prevLastT);
  saveLiveObservations(userId, liveObservations(route, fresh, lastT, now, offset), now, liveWindowMs());
}

export function rerouteTrip(userId: string, tripId: string, planId: string, routeIndex: number, deviceT?: number): { seq: number } {
  const trip = ownTrip(userId, tripId);
  if (trip.status !== 'active') throw new HttpError(409, 'Viagem já encerrada');
  const plan = getPlan(userId, planId);
  if (!plan?.routes[routeIndex]) throw new HttpError(404, 'Plano não encontrado');
  const { legs, starts, offset } = tripLegs(tripId);
  const seq = legs.length ? Number(legs.at(-1)!.seq) + 1 : 0;
  const now = Date.now();
  // Um relógio só por viagem: iniciada sem o `t` (app antigo), segue no do servidor; iniciada com ele e recalculada
  // sem (app voltou de versão), estima pela defasagem. A etapa nova nunca começa antes da atual, senão as duas
  // analisariam as mesmas amostras (relógio do aparelho ajustado no meio da viagem), nem muito depois da hora
  // estimada do aparelho.
  const deviceStart =
    offset === undefined ? null : Math.max(Math.min(deviceT ?? now + offset, now + offset + LEG_START_SLACK_MS), starts.at(-1) ?? -Infinity);
  db.prepare('INSERT INTO trip_legs (trip_id, seq, started_at, device_started_at, plan_id, route_index) VALUES (?, ?, ?, ?, ?, ?)').run(
    tripId,
    seq,
    now,
    deviceStart,
    planId,
    routeIndex,
  );
  return { seq };
}

function placeFor(places: Place[], lat: number, lon: number): Place {
  const found = matchPlace(places, lat, lon);
  if (found) return found;
  const p = newPlace(lat, lon);
  places.push(p);
  return p;
}

export function finishTrip(userId: string, tripId: string): FinishTripResponse {
  const trip = ownTrip(userId, tripId);
  if (trip.status !== 'active') throw new HttpError(409, 'Viagem já encerrada');
  const timeZone = String(trip.time_zone);
  const ctx = JSON.parse(String(trip.ctx)) as TripContext;
  const samples = getSamples(tripId);
  const { legs, starts } = tripLegs(tripId);

  const empty: FinishTripResponse = {
    actualS: 0,
    predictedS: Number(trip.predicted_s),
    baseS: Number(trip.base_s),
    errorLearnedPct: 0,
    errorBasePct: 0,
    learnedSegments: 0,
    anomalies: 0,
    arrived: false,
    message: 'Viagem curta demais para aprender algo.',
  };
  if (samples.length < 5) {
    db.prepare("UPDATE trips SET status = 'discarded', finished_at = ? WHERE id = ?").run(Date.now(), tripId);
    return empty;
  }

  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  const actualS = (last.t - first.t) / 1000;
  let learnedSegments = 0;
  let anomalies = 0;
  let arrived = false;
  let places = getPlaces(userId);
  // Sem opt-in, a viagem só alimenta o aprendizado do próprio usuário. O agregado continua sendo lido.
  const shareCrowd = getShareCrowd(userId);
  const knownOrigin = matchPlace(places, first.lat, first.lon);
  const originPlace = placeFor(places, first.lat, first.lon);
  // Feriados da região gravada no plano, a mesma que o ETA usou. Plano antigo ou apagado: calendário do fuso.
  const firstPlan = legs[0] ? getPlan(userId, String(legs[0].plan_id)) : null;
  const tripCalendar = regionalCalendar(timeZone, firstPlan?.holidayRegion);

  transaction(() => {
    legs.forEach((leg, i) => {
      const plan = getPlan(userId, String(leg.plan_id));
      const route = plan?.routes[Number(leg.route_index)]?.route;
      if (!plan || !route) return;
      const from = starts[i]!;
      const to = i + 1 < legs.length ? starts[i + 1]! : Infinity;
      const legSamples = samples.filter((s) => s.t >= from - 5000 && s.t < to);
      const trace = analyzeTrace(route, legSamples);
      if (i === legs.length - 1) arrived = trace.reachedEnd;
      if (!trace.observations.length) return;

      const keys = route.segments.map((s) => s.key);
      const user = loadStats(userId, keys);
      const crowd = loadStats(CROWD, keys);
      const singleLeg = legs.length === 1;
      const destPlace = matchPlace(places, plan.destination.lat, plan.destination.lon);
      const res = learnFromTrip({
        route,
        observations: trace.observations,
        departAt: trace.firstT ?? from,
        timeZone,
        calendar: regionalCalendar(timeZone, plan.holidayRegion),
        user,
        crowd,
        ctx,
        odKey: singleLeg && knownOrigin && destPlace ? statKey.od(knownOrigin.id, destPlace.id) : null,
        // Resíduo de ponta a ponta só faz sentido se a viagem seguiu uma única rota até o fim.
        actualTotalS: singleLeg && trace.reachedEnd && trace.coverage > 0.8 ? actualS : null,
      });
      saveStats(userId, res.user);
      if (shareCrowd) saveStats(CROWD, res.crowd);
      learnedSegments += res.learnedSegments;
      anomalies += res.anomalies.length;
      const ins = db.prepare('INSERT INTO anomalies (user_id, seg, at, expected_s, observed_s) VALUES (?, ?, ?, ?, ?)');
      for (const a of res.anomalies) ins.run(userId, a.segmentKey, Date.now(), a.expectedS, a.observedS);
    });

    // Lugares e rotina: só para viagens reais (≥ 3 min e ≥ 500 m em linha reta).
    const straight = haversine([first.lon, first.lat], [last.lon, last.lat]);
    if (actualS >= 180 && straight >= 500) {
      const departLt = localTime(first.t, timeZone, tripCalendar);
      const arriveLt = localTime(last.t, timeZone, tripCalendar);
      const destPlace = placeFor(places, last.lat, last.lon);
      places = places.map((p) =>
        p.id === destPlace.id ? recordArrival(p, last.lat, last.lon, arriveLt) : p.id === originPlace.id ? recordDeparture(p, departLt) : p,
      );
      places = inferKinds(places);
      for (const p of places) upsertPlace(userId, p);
      const routines = getRoutines(userId);
      const existing = routines.find((r) => r.originId === originPlace.id && r.destId === destPlace.id && r.dayType === departLt.dayType);
      saveRoutine(
        userId,
        recordRoutine(existing, { originId: originPlace.id, destId: destPlace.id, dayType: departLt.dayType }, departLt, first.t),
      );
      db.prepare('UPDATE trips SET origin_place = ?, dest_place = ? WHERE id = ?').run(originPlace.id, destPlace.id, tripId);
    }

    const predictedS = Number(trip.predicted_s);
    const baseS = Number(trip.base_s);
    const errL = arrived && legs.length === 1 ? Math.abs(predictedS - actualS) / actualS : null;
    const errB = arrived && legs.length === 1 ? Math.abs(baseS - actualS) / actualS : null;
    db.prepare("UPDATE trips SET status = 'done', finished_at = ?, actual_s = ?, error_learned = ?, error_base = ? WHERE id = ?").run(
      Date.now(),
      actualS,
      errL,
      errB,
      tripId,
    );
  });

  const predictedS = Number(trip.predicted_s);
  const baseS = Number(trip.base_s);
  const errorLearnedPct = (Math.abs(predictedS - actualS) / actualS) * 100;
  const errorBasePct = (Math.abs(baseS - actualS) / actualS) * 100;
  const message =
    arrived && legs.length === 1
      ? `Previsão errou ${errorLearnedPct.toFixed(0)}% (o roteador sozinho erraria ${errorBasePct.toFixed(0)}%). ${learnedSegments} trechos atualizados.`
      : `${learnedSegments} trechos atualizados com o que você percorreu.`;
  return { actualS, predictedS, baseS, errorLearnedPct, errorBasePct, learnedSegments, anomalies, arrived, message };
}
