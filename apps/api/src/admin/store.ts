import { createHash, randomInt } from 'node:crypto';
import { db, transaction } from '../db';
import { matchTotp, newTotpSecret } from './totp';

/**
 * Papel de desenvolvedor, código de ativação e registro de mudanças. O schema fica em `db.ts`, junto das outras
 * tabelas, para exportar e apagar os dados do usuário (`USER_TABLES`) sem depender deste módulo estar carregado.
 */

type Row = Record<string, string | number | null>;

// Sem 0/O e 1/I/L, que se confundem ao copiar do log.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LEN = 16;

const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

/** Maiúsculas, sem espaços nem hífens: o app aceita o código como foi copiado do log. */
export const normalizeCode = (s: string) => s.toUpperCase().replace(/[\s-]/g, '');

/** 16 caracteres de 31 símbolos, cerca de 79 bits, em grupos de 4. */
function newActivationCode(): string {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s.match(/.{4}/g)!.join('-');
}

export const developerCount = () => Number((db.prepare('SELECT COUNT(*) AS n FROM developers').get() as Row).n);

/**
 * Ao subir o servidor: sem nenhum desenvolvedor, gera um código novo de uso único e devolve para o log. O banco guarda
 * só o hash, e cada subida troca o código, então um código de log antigo deixa de valer. Com desenvolvedor, apaga
 * qualquer código pendente e devolve `null`.
 */
export function ensureActivationCode(now = Date.now()): string | null {
  return transaction(() => {
    db.prepare('DELETE FROM activation_code').run();
    if (developerCount() > 0) return null;
    const code = newActivationCode();
    db.prepare('INSERT INTO activation_code (id, code_hash, created_at) VALUES (1, ?, ?)').run(hashCode(normalizeCode(code)), now);
    return code;
  });
}

export const activationPending = () => db.prepare('SELECT 1 FROM activation_code').get() !== undefined;

export interface DeveloperRecord {
  userId: string;
  since: string;
  grantedBy: string | null;
  totp: boolean;
}

const toDeveloper = (r: Row): DeveloperRecord => ({
  userId: String(r.user_id),
  since: new Date(Number(r.created_at)).toISOString(),
  grantedBy: r.granted_by === null ? null : String(r.granted_by),
  totp: r.totp_confirmed_at !== null,
});

export function developer(userId: string): DeveloperRecord | null {
  const r = db.prepare('SELECT user_id, created_at, granted_by, totp_confirmed_at FROM developers WHERE user_id = ?').get(userId) as Row | undefined;
  return r ? toDeveloper(r) : null;
}

export function listDevelopers(): DeveloperRecord[] {
  return (db.prepare('SELECT user_id, created_at, granted_by, totp_confirmed_at FROM developers ORDER BY created_at, user_id').all() as Row[]).map(
    toDeveloper,
  );
}

export function logChange(actor: string, action: string, target: string, oldValue: string | null, newValue: string | null, now = Date.now()): void {
  db.prepare('INSERT INTO admin_log (at, actor, action, target, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?)').run(
    now,
    actor,
    action,
    target,
    oldValue,
    newValue,
  );
}

export interface LogEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string;
  oldValue: string | null;
  newValue: string | null;
}

export function listLog(limit: number, before?: number): LogEntry[] {
  const rows = db
    .prepare('SELECT * FROM admin_log WHERE id < ? ORDER BY id DESC LIMIT ?')
    .all(before ?? Number.MAX_SAFE_INTEGER, limit) as Row[];
  return rows.map((r) => ({
    id: Number(r.id),
    at: new Date(Number(r.at)).toISOString(),
    actor: String(r.actor),
    action: String(r.action),
    target: String(r.target),
    oldValue: r.old_value === null ? null : String(r.old_value),
    newValue: r.new_value === null ? null : String(r.new_value),
  }));
}

/**
 * Troca o código pelo papel, numa transação: o código sai do banco no mesmo passo em que a conta vira desenvolvedora,
 * então não vale uma segunda vez, nem em duas chamadas simultâneas. Devolve a semente do TOTP a cadastrar.
 */
export function activate(userId: string, code: string, now = Date.now()): { secret: string } | null {
  return transaction(() => {
    if (developerCount() > 0) return null;
    const used = db.prepare('DELETE FROM activation_code WHERE code_hash = ?').run(hashCode(normalizeCode(code))).changes;
    if (!used) return null;
    const secret = newTotpSecret();
    db.prepare('INSERT INTO developers (user_id, created_at, granted_by, totp_secret) VALUES (?, ?, NULL, ?)').run(userId, now, secret);
    logChange(userId, 'role.activate', userId, null, 'developer', now);
    return { secret };
  });
}

/**
 * Nova semente para quem tem o papel e ainda não confirmou o autenticador (perdeu o QR, ou recebeu o papel de outro
 * desenvolvedor). Depois da confirmação, `null`: a semente não sai mais do servidor.
 */
export function resetPendingTotp(userId: string): { secret: string } | null {
  const secret = newTotpSecret();
  const changed = db
    .prepare('UPDATE developers SET totp_secret = ?, totp_last_step = 0 WHERE user_id = ? AND totp_confirmed_at IS NULL')
    .run(secret, userId).changes;
  return changed ? { secret } : null;
}

/**
 * Confere o código do autenticador e queima o passo usado: o mesmo código (ou um mais antigo) não vale de novo.
 * `confirming` aceita a semente ainda não confirmada e marca a confirmação; sem ele, só vale semente confirmada.
 */
export function verifyTotp(userId: string, code: string, opts: { confirming?: boolean; now?: number } = {}): boolean {
  const now = opts.now ?? Date.now();
  return transaction(() => {
    const r = db.prepare('SELECT totp_secret, totp_confirmed_at, totp_last_step FROM developers WHERE user_id = ?').get(userId) as Row | undefined;
    if (!r || r.totp_secret === null) return false;
    if ((r.totp_confirmed_at !== null) === Boolean(opts.confirming)) return false;
    const step = matchTotp(String(r.totp_secret), code, now, Number(r.totp_last_step));
    if (step === null) return false;
    db.prepare('UPDATE developers SET totp_last_step = ?, totp_confirmed_at = COALESCE(totp_confirmed_at, ?) WHERE user_id = ?').run(step, now, userId);
    return true;
  });
}

/** Conta existente: tem aparelho ativo e não foi apagada. */
export const userExists = (userId: string) =>
  db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND revoked_at IS NULL').get(userId) !== undefined;

export function grantRole(actor: string, userId: string, now = Date.now()): 'granted' | 'already' {
  return transaction(() => {
    if (developer(userId)) return 'already';
    db.prepare('INSERT INTO developers (user_id, created_at, granted_by) VALUES (?, ?, ?)').run(userId, now, actor);
    logChange(actor, 'role.grant', userId, null, 'developer', now);
    return 'granted';
  });
}

/** O último desenvolvedor não sai (`'last'`): a área ficaria sem ninguém até um novo código no próximo restart. */
export function revokeRole(actor: string, userId: string, now = Date.now()): 'revoked' | 'not_found' | 'last' {
  return transaction(() => {
    if (!developer(userId)) return 'not_found';
    if (developerCount() === 1) return 'last';
    db.prepare('DELETE FROM developers WHERE user_id = ?').run(userId);
    logChange(actor, 'role.revoke', userId, 'developer', null, now);
    return 'revoked';
  });
}
