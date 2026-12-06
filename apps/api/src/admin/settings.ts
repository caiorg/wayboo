import { LIVE_MIN_USERS_FLOOR, LIVE_WINDOW_MIN_MS, LIVE_WINDOW_MS } from '@wayboo/core';
import { config } from '../config';
import { db } from '../db';

/**
 * Limites do servidor ajustáveis pela área de desenvolvedor. O valor gravado em `server_settings` vale na próxima
 * leitura, sem reiniciar. Sem valor gravado, vale o padrão da env. `min` e `max` são fixos no código: o servidor recusa
 * gravar fora deles, e um valor fora deles posto direto no banco não é usado.
 */
export interface SettingDef {
  label: string;
  unit: string;
  min: number;
  max: number;
  /** Padrão quando não há valor gravado: a env, ou a constante do código quando não há env. */
  fallback: () => number;
  /** Origem do padrão, para o app mostrar de onde ele vem. */
  env: string | null;
}

export const SETTINGS = {
  liveTrafficMinUsers: {
    label: 'Mínimo de usuários do trânsito ao vivo',
    unit: 'usuários',
    // Piso de privacidade (k-anonimato). O teto só evita erro de digitação.
    min: LIVE_MIN_USERS_FLOOR,
    max: 100,
    fallback: () => config.liveTrafficMinUsers,
    env: 'LIVE_TRAFFIC_MIN_USERS',
  },
  liveWindowMin: {
    label: 'Janela do trânsito ao vivo',
    unit: 'min',
    min: LIVE_WINDOW_MIN_MS / 60_000,
    // Teto de privacidade: `live_obs` não guarda nada por mais que isso (docs/privacidade.md).
    max: LIVE_WINDOW_MS / 60_000,
    fallback: () => LIVE_WINDOW_MS / 60_000,
    env: null,
  },
  valhallaQueueWaitS: {
    label: 'Espera máxima na fila do Valhalla',
    unit: 's',
    // Só vale com `VALHALLA_MAX_RPS` ativo. O teto deixa folga para a rota responder antes de o app desistir (25 s).
    min: 1,
    max: 10,
    fallback: () => 5,
    env: null,
  },
} satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTINGS;

export const isSettingKey = (k: string): k is SettingKey => Object.hasOwn(SETTINGS, k);

const inRange = (def: SettingDef, v: number) => Number.isInteger(v) && v >= def.min && v <= def.max;

function stored(key: SettingKey): { value: number; updatedAt: number } | null {
  const r = db.prepare('SELECT value, updated_at FROM server_settings WHERE key = ?').get(key) as { value: number; updated_at: number } | undefined;
  return r ? { value: Number(r.value), updatedAt: Number(r.updated_at) } : null;
}

/** Valor efetivo: o gravado, se dentro dos limites, senão o padrão (também preso aos limites). */
export function settingValue(key: SettingKey): number {
  const def: SettingDef = SETTINGS[key];
  const s = stored(key);
  if (s && inRange(def, s.value)) return s.value;
  return Math.min(def.max, Math.max(def.min, def.fallback()));
}

export const liveMinUsers = () => settingValue('liveTrafficMinUsers');
export const liveWindowMs = () => settingValue('liveWindowMin') * 60_000;
export const valhallaQueueWaitS = () => settingValue('valhallaQueueWaitS');

export interface SettingView {
  key: SettingKey;
  label: string;
  unit: string;
  value: number;
  default: number;
  overridden: boolean;
  min: number;
  max: number;
  env: string | null;
  updatedAt: string | null;
}

export function listSettings(): SettingView[] {
  return (Object.keys(SETTINGS) as SettingKey[]).map((key) => {
    const def: SettingDef = SETTINGS[key];
    const s = stored(key);
    const overridden = s !== null && inRange(def, s.value);
    return {
      key,
      label: def.label,
      unit: def.unit,
      value: settingValue(key),
      default: Math.min(def.max, Math.max(def.min, def.fallback())),
      overridden,
      min: def.min,
      max: def.max,
      env: def.env,
      updatedAt: overridden ? new Date(s.updatedAt).toISOString() : null,
    };
  });
}

/**
 * `null` se o valor está fora dos limites. Senão grava (ou apaga, com `value` `null`) e devolve antes e depois.
 * Quem mudou fica só em `admin_log`.
 */
export function writeSetting(key: SettingKey, value: number | null, now = Date.now()): { old: number; next: number } | null {
  const def: SettingDef = SETTINGS[key];
  if (value !== null && !inRange(def, value)) return null;
  const old = settingValue(key);
  if (value === null) db.prepare('DELETE FROM server_settings WHERE key = ?').run(key);
  else
    db.prepare(
      `INSERT INTO server_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, value, now);
  return { old, next: settingValue(key) };
}
