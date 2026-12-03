import type { AdminLogEntry, AdminMe, AdminSetting } from './api';

/** Toques na versão para ligar o modo desenvolvedor, como no Android. */
export const DEV_TAPS = 7;
/** Uma pausa maior que esta entre dois toques recomeça a contagem. */
export const DEV_TAP_GAP_MS = 1500;
/** A partir de quantos toques o app mostra quantos faltam. */
const HINT_FROM = 3;

/**
 * Conta toques seguidos. `tap` devolve quantos faltam (0 quando completou) e recomeça depois de completar ou de uma
 * pausa maior que `gapMs`.
 */
export function tapCounter(required = DEV_TAPS, gapMs = DEV_TAP_GAP_MS) {
  let count = 0;
  let last = -Infinity;
  return {
    tap(now: number): number {
      count = now - last > gapMs ? 1 : count + 1;
      last = now;
      const left = required - count;
      if (left <= 0) count = 0;
      return Math.max(0, left);
    },
  };
}

/** Texto depois de um toque na versão. `null` nos primeiros toques, que podem ser acidentais. */
export function tapHint(left: number, alreadyOn: boolean, required = DEV_TAPS): string | null {
  if (alreadyOn) return 'O modo desenvolvedor já está ligado.';
  if (left === 0) return 'Modo desenvolvedor ligado.';
  if (required - left < HINT_FROM) return null;
  return left === 1 ? 'Falta 1 toque para ligar o modo desenvolvedor.' : `Faltam ${left} toques para ligar o modo desenvolvedor.`;
}

/**
 * Etapa da área de desenvolvedor no servidor, a partir de `GET /admin/me`:
 * - `activate`: o servidor espera o código do log e esta conta pode recebê-lo.
 * - `no-role`: sem o papel e sem ativação pendente; só outro desenvolvedor dá o papel.
 * - `totp`: tem o papel, falta confirmar o autenticador.
 * - `ready`: pode ver e mudar limites, registro e papéis.
 */
export type AdminStage = 'activate' | 'no-role' | 'totp' | 'ready';

export function adminStage(me: AdminMe): AdminStage {
  if (!me.developer) return me.activationPending ? 'activate' : 'no-role';
  return me.totp ? 'ready' : 'totp';
}

/** `Retry-After` em segundos ou data HTTP; `null` quando ilegível. */
export function retryAfterSeconds(header: string | null, now = Date.now()): number | null {
  const v = header?.trim() ?? '';
  if (/^\d+$/.test(v)) return Number(v);
  const date = Date.parse(v);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - now) / 1000));
}

export function waitText(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, seconds)} s`;
  const min = Math.ceil(seconds / 60);
  return min === 1 ? '1 minuto' : `${min} minutos`;
}

/** Só o que o app precisa de um erro: `status` 0 é falha de conexão ou resposta ilegível. */
type ErrorLike = { status: number; message: string; retryAfter?: string | null };

const isErrorLike = (e: unknown): e is ErrorLike =>
  typeof e === 'object' && e !== null && typeof (e as ErrorLike).status === 'number' && typeof (e as ErrorLike).message === 'string';

/** A API responde `Erro <status>` quando o corpo não traz `error`. */
const generic = (e: ErrorLike) => !e.message || e.message === `Erro ${e.status}`;

/**
 * Mensagem para a tela. As da API já são claras em PT-BR e passam como vieram; 429 usa o `Retry-After`, e 403 e 409
 * sem mensagem ganham uma explicação.
 */
export function adminErrorMessage(e: unknown, now = Date.now()): string {
  if (!isErrorLike(e)) return e instanceof Error && e.message ? e.message : 'Algo deu errado. Tente de novo.';
  if (e.status === 429) {
    const s = retryAfterSeconds(e.retryAfter ?? null, now);
    return s === null ? 'Muitas tentativas. Espere um pouco e tente de novo.' : `Muitas tentativas. Tente de novo em ${waitText(s)}.`;
  }
  if (!generic(e)) return e.message;
  if (e.status === 403) return 'Esta conta não tem permissão para isso, ou o código do autenticador não vale.';
  if (e.status === 409) return 'O servidor mudou desde a última leitura. Atualize a área de desenvolvedor.';
  return e.message || `Erro ${e.status}`;
}

/**
 * Depois deste erro, o papel ou o autenticador podem ter mudado no servidor e o app relê `GET /admin/me`. Código errado
 * não entra: a conta continua igual.
 */
export function staleAfter(e: unknown): boolean {
  if (!isErrorLike(e)) return false;
  if (e.status === 409) return /autenticador/i.test(e.message);
  return e.status === 403 && !/código/i.test(e.message);
}

/** Código do autenticador: 6 dígitos. Espaços do meio, como alguns apps mostram, saem. */
export function totpInput(raw: string): string | null {
  const v = raw.replace(/\s/g, '');
  return /^\d{6}$/.test(v) ? v : null;
}

/** Valor digitado para um limite: inteiro dentro dos limites, ou a explicação do erro. */
export function settingInput(raw: string, s: Pick<AdminSetting, 'min' | 'max'>): { value: number } | { error: string } {
  const v = raw.trim();
  const n = /^-?\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < s.min || n > s.max) return { error: `Use um número inteiro de ${s.min} a ${s.max}.` };
  return { value: n };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const accountIdInput = (raw: string): string | null => (UUID.test(raw.trim()) ? raw.trim().toLowerCase() : null);

const ACTIONS: Record<string, string> = {
  'setting.set': 'Limite alterado',
  'setting.reset': 'Limite voltou ao padrão',
  'role.activate': 'Ativação pelo código do log',
  'role.grant': 'Papel dado',
  'role.revoke': 'Papel tirado',
};

/** Contas aparecem pelos 8 primeiros caracteres do id, os mesmos que a API usa no nome do autenticador. */
export const shortId = (id: string) => id.slice(0, 8);

/** Uma linha do registro em texto: o que mudou, onde, de quanto para quanto e quem mudou. */
export function logLine(e: AdminLogEntry, labels: Record<string, string> = {}): { title: string; detail: string } {
  const title = ACTIONS[e.action] ?? e.action;
  const target = e.action.startsWith('role.') ? `conta ${shortId(e.target)}` : (labels[e.target] ?? e.target);
  const change = e.action.startsWith('setting.') ? `: ${e.oldValue ?? '—'} → ${e.newValue ?? '—'}` : '';
  return { title, detail: `${target}${change} · por ${shortId(e.actor)}` };
}
