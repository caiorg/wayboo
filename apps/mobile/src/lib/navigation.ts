import {
  appendPath,
  createNavigator,
  cumulativeDistances,
  INSTRUCTION_LANGUAGE,
  markVisitedStops,
  rerouteRequest,
  simulateDrive,
  splitTrail,
  type Coord,
  type FinishTripResponse,
  type NavFix,
  type NavState,
  type Navigator,
  type PlanResponse,
  type Route,
  type RouteTrail,
  type TraceSample,
  type TripStop,
} from '@wayboo/core';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as Speech from 'expo-speech';
import { create } from 'zustand';
import { clearActiveTrip, loadActiveTrip, saveActiveTrip } from './activeTrip';
import { api, ApiError } from './api';
import { BACKGROUND_LOCATION_SUPPORTED, startBackgroundLocation, stopBackgroundLocation } from './backgroundLocation';
import { askNotificationPermission } from './notificationPermission';
import { useLocationStore } from './location';
import { normalizeApiUrl, useSettings } from './store';
import { activateVoiceAudio, deactivateVoiceAudio } from './voiceAudioSession';

type Status = 'idle' | 'navigating' | 'arrived';

interface NavSession {
  status: Status;
  plan: PlanResponse | null;
  route: Route | null;
  /** Paradas do plano original; as visitadas não voltam nos recálculos. */
  stops: TripStop[];
  nav: NavState | null;
  /** Trajeto percorrido desde o início da viagem, inclusive nas rotas anteriores aos recálculos, e rota restante. */
  trail: RouteTrail | null;
  tripId: string | null;
  simulated: boolean;
  rerouting: boolean;
  muted: boolean;
  result: FinishTripResponse | null;
  error: string | null;
}

export const useNavSession = create<NavSession>(() => ({
  status: 'idle',
  plan: null,
  route: null,
  stops: [],
  nav: null,
  trail: null,
  tripId: null,
  simulated: false,
  rerouting: false,
  muted: false,
  result: null,
  error: null,
}));

const KEEP_AWAKE_TAG = 'wayboo-nav';
const SIM_SPEEDUP = 6;
const FLUSH_EVERY_MS = 15_000;
/** Limite de `SamplesSchema` na API. */
const MAX_SAMPLES_PER_POST = 2000;
const BACKGROUND_UNAVAILABLE = 'Com a tela bloqueada, a navegação pausa neste aparelho.';

let navigator: Navigator | null = null;
let unsubscribe: (() => void) | null = null;
let simTimer: ReturnType<typeof setInterval> | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
/** Rastro de uma viagem. Cada navegação tem o seu: um envio atrasado de outra viagem não mistura amostras. */
interface Trace {
  tripId: string | null;
  samples: TraceSample[];
  /** Lote enviado ao servidor e ainda sem resposta: entra na gravação até a confirmação. */
  inFlight: TraceSample[];
  sending: Promise<void> | null;
  lastSentAt: number;
}

const newTrace = (): Trace => ({ tripId: null, samples: [], inFlight: [], sending: null, lastSentAt: Date.now() });
let trace = newTrace();
let lastRerouteAt = 0;
/** Percorrido antes da rota atual: as rotas trocadas nos recálculos e os desvios até a origem de cada nova. */
let traveledBefore: Coord[] = [];
/** Fixes fora da rota desde que o carro saiu dela. Viram parte do percorrido quando o recálculo troca a rota. */
let detour: { t: number; at: Coord }[] = [];
/** Distâncias acumuladas da rota atual, calculadas uma vez por rota. */
let routeCum: number[] = [];
let finishing = false;
/** Sobe a cada início e fim: uma resposta assíncrona de uma navegação que já acabou é descartada. */
let sessionGen = 0;
let keepAwakeActive = false;
let keepAwakeQueue: Promise<void> = Promise.resolve();

/** Passa a seguir `route`, com `before` como o percorrido até a origem dela. */
function trailFor(route: Route, before: Coord[]): RouteTrail {
  traveledBefore = before;
  detour = [];
  routeCum = cumulativeDistances(route.geometry);
  return splitTrail(before, route.geometry, routeCum, 0);
}

/**
 * Serializa ativar e desativar o wake lock: parar antes de a ativação terminar não deixa a tela presa acesa.
 * Falhas são ignoradas (web sem a API, HTTP fora de localhost, aba oculta): a navegação segue e só a tela pode apagar.
 */
function queueKeepAwake(op: () => Promise<void>) {
  keepAwakeQueue = keepAwakeQueue.then(op).catch(() => {});
}

function acquireKeepAwake() {
  queueKeepAwake(async () => {
    if (keepAwakeActive) return;
    await activateKeepAwakeAsync(KEEP_AWAKE_TAG);
    keepAwakeActive = true;
  });
}

function releaseKeepAwake() {
  queueKeepAwake(async () => {
    // Na web, desativar uma tag que não está ativa lança ERR_KEEP_AWAKE_TAG_INVALID.
    if (!keepAwakeActive) return;
    // Só marca inativo após sucesso: se falhar, a próxima liberação tenta de novo.
    await deactivateKeepAwake(KEEP_AWAKE_TAG);
    keepAwakeActive = false;
  });
}

/**
 * Vozes de efeito e sintetizadores antigos da Apple. O Chrome e o Safari as listam antes das naturais
 * (Eddy e Grandpa antes de Luciana em pt-BR).
 */
const NOVELTY_VOICES = new Set([
  'Albert', 'Bad News', 'Bahh', 'Bells', 'Boing', 'Bubbles', 'Cellos', 'Eddy', 'Flo', 'Fred', 'Good News', 'Grandma',
  'Grandpa', 'Jester', 'Junior', 'Kathy', 'Organ', 'Ralph', 'Reed', 'Rocko', 'Sandy', 'Shelley', 'Superstar',
  'Trinoids', 'Whisper', 'Wobble', 'Zarvox',
]);

export type VoiceInfo = Pick<Speech.Voice, 'identifier' | 'name' | 'language' | 'quality'> &
  Partial<Pick<Speech.WebVoice, 'isDefault' | 'localService'>>;

const languageTag = (language: string) => language.replace(/_/g, '-').toLowerCase();

function isNovelty(v: VoiceInfo): boolean {
  // iOS: com.apple.eloquence.pt-BR.Eddy, com.apple.speech.synthesis.voice.Bubbles. Web: "Eddy (Portuguese (Brazil))".
  return /eloquence|speech\.synthesis\.voice/i.test(v.identifier) || NOVELTY_VOICES.has(v.name.split(' (')[0]!);
}

/**
 * Melhor voz para falar um texto em `language`, seja qual for o idioma do aparelho. Ordem: mesmo idioma e região
 * (pt-BR), mesmo idioma de outra região (pt-PT), voz natural, qualidade Enhanced, voz padrão do sistema, voz local.
 * Empate fica com a primeira da lista. Nenhuma voz no idioma: null, e a fala usa só `language`.
 */
export function pickVoice(voices: VoiceInfo[], language: string): VoiceInfo | null {
  const want = languageTag(language);
  const base = want.split('-')[0];
  let best: VoiceInfo | null = null;
  let bestScore = 0;
  for (const v of voices) {
    const tag = languageTag(v.language);
    const lang = tag === want ? 2 : tag.split('-')[0] === base ? 1 : 0;
    if (lang === 0) continue;
    const score =
      lang * 16 +
      (isNovelty(v) ? 0 : 8) +
      (v.quality === Speech.VoiceQuality.Enhanced ? 4 : 0) +
      (v.isDefault ? 2 : 0) +
      (v.localService === false ? 0 : 1);
    if (score > bestScore) {
      best = v;
      bestScore = score;
    }
  }
  return best;
}

const VOICES_TIMEOUT_MS = 2000;
const voiceByLanguage = new Map<string, Promise<string | null>>();

/**
 * Identificador da voz para `language`, resolvido uma vez por navegação. Na web, a lista de vozes pode demorar ou
 * nunca chegar: depois de VOICES_TIMEOUT_MS, a fala segue só com `language`.
 */
function voiceFor(language: string): Promise<string | null> {
  const cached = voiceByLanguage.get(language);
  if (cached) return cached;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Speech.Voice[]>((resolve) => {
    timer = setTimeout(() => resolve([]), VOICES_TIMEOUT_MS);
  });
  const found = Promise.race([Speech.getAvailableVoicesAsync(), timeout])
    .catch(() => [] as Speech.Voice[])
    .then((voices) => {
      clearTimeout(timer);
      return pickVoice(voices, language)?.identifier ?? null;
    });
  voiceByLanguage.set(language, found);
  return found;
}

/** Sobe a cada fala, no fim da navegação e ao ativar o mudo: uma fala que ainda espera a voz e ficou velha é descartada. */
let speechGen = 0;

const canSpeak = () => useSettings.getState().voice && !useNavSession.getState().muted;

/** Início da fala em curso. Sem callback de fim (o Chrome às vezes não dispara), vale por até `SPEECH_MAX_MS`. */
let speakingSince: number | null = null;
const SPEECH_MAX_MS = 20_000;

const isSpeaking = () => speakingSince !== null && Date.now() - speakingSince < SPEECH_MAX_MS;

function speak(text: string) {
  if (!canSpeak()) return;
  const gen = ++speechGen;
  speakingSince = Date.now();
  const done = () => {
    if (gen !== speechGen) return;
    speakingSince = null;
    void deactivateVoiceAudio();
  };
  void (async () => {
    const id = await voiceFor(INSTRUCTION_LANGUAGE);
    if (gen !== speechGen) return;
    if (!canSpeak()) return done();
    await activateVoiceAudio();
    if (gen !== speechGen) return;
    if (!canSpeak()) return done();
    Speech.stop();
    Speech.speak(text, {
      language: INSTRUCTION_LANGUAGE,
      voice: id ?? undefined,
      rate: 1.02,
      onDone: done,
      onStopped: done,
      onError: done,
    });
  })();
}

/** Corta a fala em curso e descarta a pendente. A sessão de áudio só desativa depois do corte e se nada voltou a falar. */
function silence() {
  const gen = ++speechGen;
  speakingSince = null;
  void Promise.resolve(Speech.stop())
    .catch(() => {})
    .then(() => {
      if (gen === speechGen) void deactivateVoiceAudio();
    });
}

const currentApiUrl = () => normalizeApiUrl(useSettings.getState().apiUrl);

/**
 * Grava a navegação real em curso para retomá-la se o app fechar. A simulação não é gravada.
 * Só a rota seguida entra no plano gravado, e o rastro só quando há viagem no servidor para recebê-lo.
 */
function persistTrip(): Promise<void> {
  const s = useNavSession.getState();
  if (s.status !== 'navigating' || s.simulated || finishing || !s.plan || !s.route) return Promise.resolve();
  const routeId = s.route.id;
  const chosen = s.plan.routes.find((r) => r.route.id === routeId);
  if (!chosen) return Promise.resolve();
  return saveActiveTrip({
    savedAt: Date.now(),
    apiUrl: currentApiUrl(),
    plan: { ...s.plan, routes: [chosen], recommendedIndex: 0 },
    routeIndex: 0,
    stops: s.stops,
    tripId: s.tripId,
    traveled: traveledBefore,
    // Se o app fechar no meio do envio, a retomada reenvia o lote. Duplicatas têm o mesmo `t` e não mudam a análise.
    buffer: s.tripId ? [...trace.inFlight, ...trace.samples] : [],
  });
}

/** Um envio por vez em cada viagem. Quem chama durante um envio espera o mesmo, que segue até o rastro esvaziar. */
function flush(t: Trace = trace): Promise<void> {
  t.sending ??= send(t).finally(() => {
    t.sending = null;
  });
  return t.sending;
}

async function send(t: Trace) {
  t.lastSentAt = Date.now();
  while (t.tripId && t.samples.length > 0) {
    const batch = t.samples.slice(0, MAX_SAMPLES_PER_POST);
    t.samples = t.samples.slice(batch.length);
    t.inFlight = batch;
    try {
      // Grava antes de enviar: se o app fechar durante o envio, a retomada ainda tem o lote.
      if (t === trace) await persistTrip();
      await api.samples(t.tripId, batch);
    } catch {
      // Sem rede: devolve ao buffer para a próxima tentativa (limite para não crescer sem fim).
      t.samples = [...batch, ...t.samples].slice(-5000);
      return;
    } finally {
      t.inFlight = [];
    }
  }
}

function cleanup() {
  sessionGen++;
  void stopBackgroundLocation();
  unsubscribe?.();
  unsubscribe = null;
  if (simTimer) clearInterval(simTimer);
  if (flushTimer) clearInterval(flushTimer);
  simTimer = null;
  flushTimer = null;
  navigator = null;
  silence();
  releaseKeepAwake();
}

async function reroute(fix: NavFix) {
  const s = useNavSession.getState();
  if (!s.plan || s.rerouting) return;
  const gen = sessionGen;
  lastRerouteAt = Date.now();
  // Percorrido até a origem da rota nova: o trecho na rota atual e o desvio até este fix. Capturado antes das
  // chamadas, porque os fixes que chegam durante elas avançam o percorrido e limpam o desvio se o carro voltar à rota.
  const before = appendPath(s.trail?.traveled ?? traveledBefore, detour.map((d) => d.at));
  useNavSession.setState({ rerouting: true });
  speak('Recalculando rota');
  try {
    const { avoidTolls, avoidHighways } = useSettings.getState();
    const next = await api.plan(rerouteRequest(s.plan, fix, s.stops, { avoidTolls, avoidHighways, avoidFerries: false }));
    if (gen !== sessionGen) return;
    const chosen = next.routes[next.recommendedIndex]!;
    // A etapa nova começa no fix que saiu da rota, a origem do plano novo.
    if (s.tripId) await api.reroute(s.tripId, next.planId, next.recommendedIndex, fix.t);
    // Encerrada (ou trocada por outra) durante o recálculo: não ressuscita o navegador.
    if (gen !== sessionGen || finishing || useNavSession.getState().status !== 'navigating') return;
    // Só depois do registro: se ele falhar, navegador, rota e plano continuam todos na rota anterior.
    // Os trechos já avisados passam adiante para o aviso de velocidade não se repetir na rota nova.
    navigator = createNavigator(chosen.route, {
      segmentDurationsS: chosen.eta.segmentDurationsS,
      speedWarnings: navigator?.speedWarnings(),
    });
    const trail = trailFor(chosen.route, before);
    useNavSession.setState({ route: chosen.route, trail, plan: { ...next, destination: s.plan.destination }, rerouting: false, error: null });
    void persistTrip();
  } catch (e) {
    if (gen !== sessionGen) return;
    // Sem rede o navegador antigo continua valendo: a orientação segue pela rota já calculada.
    const error = e instanceof ApiError && e.status === 0 ? 'Sem conexão: seguindo a rota anterior.' : e instanceof Error ? e.message : 'Falha ao recalcular';
    useNavSession.setState({ rerouting: false, error });
  }
}

function onFix(fix: NavFix) {
  if (!navigator || finishing) return;
  const st = navigator.update(fix, { speaking: isSpeaking() });
  const s = useNavSession.getState();
  const stops = markVisitedStops(s.stops, fix, { alongM: st.alongM, project: navigator.project, lastWithin: navigator.lastWithin });
  detour = st.offRoute ? [...detour, { t: fix.t, at: [fix.lon, fix.lat] }] : [];
  const trail = s.route ? splitTrail(traveledBefore, s.route.geometry, routeCum, st.alongM) : null;
  useNavSession.setState(stops === s.stops ? { nav: st, trail } : { nav: st, trail, stops });
  if (st.announcement) speak(st.announcement);
  if (!s.simulated) {
    trace.samples.push({ t: fix.t, lat: fix.lat, lon: fix.lon, speed: fix.speed ?? null, heading: fix.heading ?? null, accuracy: fix.accuracy ?? null });
    // O Android pausa os timers do JS com o app em segundo plano; os fixes da task continuam chegando.
    if (Date.now() - trace.lastSentAt >= FLUSH_EVERY_MS) void flush();
  }
  if (stops !== s.stops) void persistTrip();
  if (st.arrived) {
    void stopNavigation();
    return;
  }
  if (st.offRoute && !s.rerouting && Date.now() - lastRerouteAt > 12_000) void reroute(fix);
}

export async function startNavigation(plan: PlanResponse, routeIndex: number, simulate: boolean): Promise<void> {
  cleanup();
  finishing = false;
  const t = (trace = newTrace());
  // O intervalo entre recálculos é por navegação: um recálculo da anterior não atrasa o desta.
  lastRerouteAt = 0;
  const chosen = plan.routes[routeIndex];
  if (!chosen) return;
  // Vozes podem ter sido instaladas desde a última navegação; já começa a buscar para a primeira fala.
  voiceByLanguage.clear();
  void voiceFor(INSTRUCTION_LANGUAGE);
  navigator = createNavigator(chosen.route, { segmentDurationsS: chosen.eta.segmentDurationsS });
  useNavSession.setState({
    status: 'navigating',
    plan,
    route: chosen.route,
    stops: plan.waypoints.map((w) => ({ lat: w.lat, lon: w.lon, visited: false })),
    nav: null,
    trail: trailFor(chosen.route, []),
    tripId: null,
    simulated: simulate,
    rerouting: false,
    result: null,
    error: null,
  });
  acquireKeepAwake();
  const gen = sessionGen;

  if (simulate) {
    // Simulação não grava viagem: o tempo é acelerado e ensinaria durações falsas ao modelo.
    const drive = simulateDrive(chosen.route, chosen.eta.segmentDurationsS, Date.now(), 1, 3);
    simTimer = setInterval(() => {
      const next = drive.next();
      if (next.done) {
        void stopNavigation();
        return;
      }
      useLocationStore.setState({ fix: next.value });
      onFix(next.value);
    }, 1000 / SIM_SPEEDUP);
    return;
  }

  void startBackground(plan.destinationName, gen, true);
  void persistTrip();

  try {
    const { tripId } = await api.startTrip(plan.planId, routeIndex);
    // Encerrada durante o startTrip: a resposta não pode mexer na sessão seguinte.
    if (gen !== sessionGen) {
      // Sem amostras, o servidor descarta a viagem ao encerrá-la.
      void api.finishTrip(tripId).catch(() => {});
      return;
    }
    t.tripId = tripId;
    useNavSession.setState({ tripId });
    void persistTrip();
  } catch (e) {
    if (gen !== sessionGen) return;
    // Sem servidor a navegação continua; só não haverá aprendizado desta viagem.
    useNavSession.setState({ error: e instanceof Error ? e.message : 'Viagem não registrada' });
  }
  followLocation(t);
}

/**
 * Inicia já, com o app na tela: o Android recusa o serviço em primeiro plano depois que o app sai dela. Com
 * `askNotifications` (Iniciar, não a retomada), pede antes a permissão da notificação do serviço, com o app ainda na tela.
 */
async function startBackground(destinationName: PlanResponse['destinationName'], gen: number, askNotifications = false) {
  if (!BACKGROUND_LOCATION_SUPPORTED || !useSettings.getState().backgroundNav) return;
  if (askNotifications) await askNotificationPermission();
  // Encerrada durante o pedido: não liga o GPS em segundo plano sem navegação.
  if (gen !== sessionGen) return;
  const ok = await startBackgroundLocation(destinationName);
  if (!ok && gen === sessionGen && !useNavSession.getState().error) useNavSession.setState({ error: BACKGROUND_UNAVAILABLE });
}

/** Liga a navegação real ao GPS e ao envio periódico do rastro, que também grava a viagem. */
function followLocation(t: Trace) {
  t.lastSentAt = Date.now();
  flushTimer = setInterval(() => {
    void flush(t).then(persistTrip);
  }, FLUSH_EVERY_MS);
  unsubscribe = useLocationStore.subscribe((state, prev) => {
    if (state.fix && state.fix !== prev.fix) onFix(state.fix);
  });
  const current = useLocationStore.getState().fix;
  if (current) onFix(current);
}

/**
 * Retoma a navegação gravada quando o app reabre (o sistema pode tê-lo fechado no meio da viagem, com ou sem rede).
 * Não chama o servidor: a rota, as paradas visitadas e o rastro pendente vêm do aparelho.
 */
export async function resumeNavigation(): Promise<boolean> {
  if (useNavSession.getState().status !== 'idle') return false;
  const gen = sessionGen;
  const saved = await loadActiveTrip(currentApiUrl());
  // Outra navegação começou (e talvez já acabou) durante a leitura: o registro lido é de uma viagem encerrada.
  if (!saved || gen !== sessionGen || useNavSession.getState().status !== 'idle') return false;
  const chosen = saved.plan.routes[saved.routeIndex]!;
  cleanup();
  finishing = false;
  const t = (trace = newTrace());
  t.tripId = saved.tripId;
  t.samples = saved.buffer;
  lastRerouteAt = 0;
  voiceByLanguage.clear();
  void voiceFor(INSTRUCTION_LANGUAGE);
  navigator = createNavigator(chosen.route, { segmentDurationsS: chosen.eta.segmentDurationsS });
  useNavSession.setState({
    status: 'navigating',
    plan: saved.plan,
    route: chosen.route,
    stops: saved.stops,
    nav: null,
    trail: trailFor(chosen.route, saved.traveled ?? []),
    tripId: saved.tripId,
    simulated: false,
    rerouting: false,
    result: null,
    error: null,
  });
  acquireKeepAwake();
  void startBackground(saved.plan.destinationName, sessionGen);
  followLocation(t);
  return true;
}

export async function stopNavigation(): Promise<void> {
  if (finishing) return;
  finishing = true;
  const { tripId, simulated, nav } = useNavSession.getState();
  const t = trace;
  cleanup();
  void clearActiveTrip();
  if (simulated || !tripId) {
    useNavSession.setState({ status: nav?.arrived ? 'arrived' : 'idle', result: null });
    return;
  }
  await flush(t);
  try {
    const result = await api.finishTrip(tripId);
    useNavSession.setState({ status: 'arrived', result });
  } catch (e) {
    useNavSession.setState({ status: 'idle', error: e instanceof Error ? e.message : 'Falha ao encerrar viagem' });
  }
}

export function toggleMute() {
  const muted = !useNavSession.getState().muted;
  if (muted) silence();
  useNavSession.setState({ muted });
}

export function dismissSession() {
  useNavSession.setState({ status: 'idle', plan: null, route: null, stops: [], nav: null, trail: null, tripId: null, result: null, error: null });
}
