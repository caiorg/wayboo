import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP da RFC 6238 com os parâmetros que todo autenticador aceita sem configuração: HMAC-SHA1, 6 dígitos, passo de
 * 30 s. A tolerância é de um passo para cada lado, para relógios com até ~30 s de diferença.
 */
export const TOTP_STEP_S = 30;
export const TOTP_DIGITS = 6;
const TOLERANCE_STEPS = 1;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    const i = BASE32.indexOf(ch);
    if (i < 0) throw new Error('base32 inválido');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Semente de 160 bits, o tamanho do HMAC-SHA1 recomendado pela RFC 4226, em base32. */
export const newTotpSecret = () => base32Encode(randomBytes(20));

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_S);

/** Código do passo `step` (RFC 4226, truncamento dinâmico). */
export function hotp(secret: Buffer, step: number, digits = TOTP_DIGITS): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/**
 * Passo em que `code` vale, dentro da tolerância, ou `null`. Compara todos os candidatos em tempo constante e sem
 * parar no primeiro acerto, para o tempo de resposta não indicar qual passo casou. Passos até `lastStep` não valem:
 * um código já usado não serve de novo, nem um mais antigo que ele.
 */
export function matchTotp(secretB32: string, code: string, nowMs: number, lastStep: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretB32);
  const given = Buffer.from(code);
  const current = totpStep(nowMs);
  let found: number | null = null;
  for (let d = -TOLERANCE_STEPS; d <= TOLERANCE_STEPS; d++) {
    const step = current + d;
    const ok = timingSafeEqual(Buffer.from(hotp(secret, step)), given);
    if (ok && step > lastStep && found === null) found = step;
  }
  return found;
}

/** URL `otpauth://` que o app mostra como QR. Leva a semente: só sai na resposta do cadastro do autenticador. */
export function otpauthUrl(secretB32: string, account: string): string {
  const label = encodeURIComponent(`Wayboo:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer: 'Wayboo', algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_S) });
  return `otpauth://totp/${label}?${q}`;
}
