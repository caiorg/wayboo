import { retryAfterSeconds, waitText } from './devMode';

/** O alfabeto do servidor: sem 0/O e 1/I/L, que se confundem ao digitar. */
const CODE = /^[A-HJKMNP-Z2-9]{8}$/;

/** O valor de `code` num link do QR (`wayboo://pair?code=...`); senão, o texto como veio. */
function unwrap(raw: string): string {
  const m = /[?&]code=([^&#]*)/.exec(raw);
  if (!m) return raw;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

/** Código digitado, colado ou lido do link do QR, no formato `XXXX-XXXX`; `null` se não tem 8 símbolos válidos. */
export function pairingCodeInput(raw: string): string | null {
  const v = unwrap(raw).toUpperCase().replace(/[\s-]/g, '');
  return CODE.test(v) ? `${v.slice(0, 4)}-${v.slice(4)}` : null;
}

/** Formata enquanto a pessoa digita: maiúsculas, só letras e números, hífen depois do quarto. */
export function typingPairingCode(raw: string): string {
  const v = unwrap(raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
}

/** Segundos inteiros até `expiresAt`, nunca negativos. */
export const secondsLeft = (expiresAt: string, now = Date.now()) => Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));

/** `4:05`. */
export const countdown = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

type ErrorLike = { status: number; message: string; retryAfter?: string | null };

const isErrorLike = (e: unknown): e is ErrorLike =>
  typeof e === 'object' && e !== null && typeof (e as ErrorLike).status === 'number' && typeof (e as ErrorLike).message === 'string';

/** Mensagem para a tela depois de uma falha ao gerar ou usar o código. */
export function pairingErrorMessage(e: unknown, now = Date.now()): string {
  if (!isErrorLike(e)) return e instanceof Error && e.message ? e.message : 'Algo deu errado. Tente de novo.';
  if (e.status === 429) {
    const s = retryAfterSeconds(e.retryAfter ?? null, now);
    return s === null ? 'Muitas tentativas. Espere um pouco e tente de novo.' : `Muitas tentativas. Tente de novo em ${waitText(s)}.`;
  }
  if (e.status === 403) return 'Código inválido, vencido ou já usado. Gere outro no aparelho conectado.';
  if (e.status === 404) return 'Este servidor ainda não conecta aparelhos por código. Atualize a API.';
  return e.message || `Erro ${e.status}`;
}
