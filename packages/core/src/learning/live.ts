import type { Route } from '../types';
import { logRatio, MIN_LEARN_BASE_S } from './stats';

/**
 * Trânsito ao vivo: o que quem tem opt-in mediu nos últimos 15 min, por trecho.
 *
 * Cada usuário conta uma vez por trecho, com a observação mais recente. O trecho só é publicado com
 * pelo menos `minUsers` usuários distintos na janela (k-anonimato), sem contar quem consulta: a medida
 * dele fica de fora, senão com `minUsers` 2 ele leria a de outra pessoa. Dentro da janela, o peso cai à
 * metade a cada 5 min. No ETA, o ao vivo puxa o histórico em direção ao observado agora, com mais
 * força quanto mais recente e numeroso, e perde efeito nos trechos alcançados mais tarde.
 */

export const LIVE_WINDOW_MS = 15 * 60_000;
export const LIVE_HALF_LIFE_MS = 5 * 60_000;
/** Um trecho alcançado 45 min depois do instante das observações já não usa o ao vivo. */
export const LIVE_HORIZON_MS = 45 * 60_000;
export const LIVE_MIN_USERS = 3;
/** Piso de privacidade do mínimo de usuários: nenhum ajuste (env ou área de desenvolvedor) publica um trecho com menos. */
export const LIVE_MIN_USERS_FLOOR = 2;
/** Menor janela aceita. A maior é `LIVE_WINDOW_MS`, o prazo de `live_obs` descrito em docs/privacidade.md. */
export const LIVE_WINDOW_MIN_MS = 5 * 60_000;
/** Peso equivalente do histórico: com peso ao vivo `w`, o ao vivo leva `w / (w + 1)` do caminho. */
const LIVE_PRIOR_K = 1;

/** Observação guardada: o log da razão de um trecho e o instante, no relógio do servidor, em que o usuário saiu dele. */
export interface LiveObservation {
  seg: string;
  contributor: string;
  t: number;
  x: number;
}

export interface LiveSegment {
  /** Média ponderada do log da razão. */
  mean: number;
  /** Soma dos pesos (cada usuário vale até 1, menos quanto mais antiga a observação). */
  w: number;
  users: number;
}

export type LiveMap = Map<string, LiveSegment>;

/** Trechos publicados e o instante a que se referem. */
export interface LiveTraffic {
  segments: LiveMap;
  at: number;
}

/**
 * Converte as observações de um rastro em curso para a camada ao vivo.
 * A saída do trecho, no relógio do aparelho, passa para o do servidor descontando `clockOffsetMs`, quanto o
 * aparelho estava à frente do servidor no início da viagem. Como nenhuma amostra é do futuro, a defasagem é
 * pelo menos `lastSampleT - now`. Sem `clockOffsetMs` (app antigo), vale esse mínimo: a idade sai da distância até
 * a última amostra, e um lote que chegou atrasado parece mais recente do que é. Um relógio de aparelho errado não
 * desloca a janela.
 */
export function liveObservations(
  route: Route,
  observations: { index: number; enteredAt: number; durationS: number }[],
  lastSampleT: number,
  now: number,
  clockOffsetMs = -Infinity,
): { seg: string; t: number; x: number }[] {
  const out: { seg: string; t: number; x: number }[] = [];
  const offset = Math.max(clockOffsetMs, lastSampleT - now);
  for (const o of observations) {
    const seg = route.segments[o.index];
    if (!seg || seg.baseDurationS < MIN_LEARN_BASE_S || o.durationS <= 0) continue;
    const exitAt = o.enteredAt + o.durationS * 1000;
    const t = Math.min(now, exitAt - offset);
    if (t < now - LIVE_WINDOW_MS) continue;
    out.push({ seg: seg.key, t: Math.round(t), x: logRatio(o.durationS, seg.baseDurationS) });
  }
  return out;
}

/** Prende a janela entre `LIVE_WINDOW_MIN_MS` e `LIVE_WINDOW_MS`. */
export const clampLiveWindow = (ms: number) => Math.min(LIVE_WINDOW_MS, Math.max(LIVE_WINDOW_MIN_MS, ms));

/**
 * Agrega as observações da janela de `windowMs` que termina em `now`, sem as de `exclude` (quem consulta).
 * Trechos com menos de `minUsers` usuários ficam de fora. `minUsers` abaixo de `LIVE_MIN_USERS_FLOOR` vale o piso,
 * e `windowMs` fica entre `LIVE_WINDOW_MIN_MS` e `LIVE_WINDOW_MS`.
 */
export function aggregateLive(
  observations: LiveObservation[],
  now: number,
  minUsers = LIVE_MIN_USERS,
  exclude?: string,
  windowMs = LIVE_WINDOW_MS,
): LiveMap {
  const k = Math.max(LIVE_MIN_USERS_FLOOR, minUsers);
  const from = now - clampLiveWindow(windowMs);
  const latest = new Map<string, Map<string, LiveObservation>>();
  for (const o of observations) {
    if (o.contributor === exclude || o.t > now || o.t < from) continue;
    let bySeg = latest.get(o.seg);
    if (!bySeg) latest.set(o.seg, (bySeg = new Map()));
    const prev = bySeg.get(o.contributor);
    if (!prev || o.t > prev.t) bySeg.set(o.contributor, o);
  }
  const out: LiveMap = new Map();
  for (const [seg, bySeg] of latest) {
    if (bySeg.size < k) continue;
    let w = 0;
    let sum = 0;
    for (const o of bySeg.values()) {
      const weight = 0.5 ** ((now - o.t) / LIVE_HALF_LIFE_MS);
      w += weight;
      sum += weight * o.x;
    }
    out.set(seg, { mean: sum / w, w, users: bySeg.size });
  }
  return out;
}

/** Validade (0..1) da medida de `at` para um trecho alcançado em `entryAt`: cai linearmente até zero no horizonte. */
export function liveFade(entryAt: number, at: number): number {
  return Math.max(0, 1 - Math.abs(entryAt - at) / LIVE_HORIZON_MS);
}

/**
 * Fração (0..1) do caminho entre o histórico e o ao vivo para um trecho alcançado em `entryAt`:
 * `mean = hist + alpha · (live.mean − hist)`.
 */
export function liveAlpha(live: LiveSegment, entryAt: number, at: number): number {
  return (liveFade(entryAt, at) * live.w) / (live.w + LIVE_PRIOR_K);
}
