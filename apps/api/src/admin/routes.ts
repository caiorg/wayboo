import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { transaction } from '../db';
import { HttpError } from '../providers/http';
import { fixedWindowLimiter, ipKey } from '../rate-limit';
import { isSettingKey, listSettings, writeSetting } from './settings';
import {
  activate,
  activationPending,
  developer,
  developerCount,
  grantRole,
  listDevelopers,
  listLog,
  logChange,
  resetPendingTotp,
  revokeRole,
  userExists,
  verifyTotp,
} from './store';
import { otpauthUrl } from './totp';

type Auth = (req: FastifyRequest) => { userId: string; deviceId: string };

/** Limites dos endpoints de admin. Em memória, por processo, como os outros limites da API. */
export const ADMIN_RATE = {
  /** Qualquer rota de `/admin`, por usuário e por IP. */
  perUser: 60,
  perIp: 120,
  windowMs: 60_000,
  /** Tentativas do código de ativação, por IP e no total: o código é forte, isso só corta varredura. */
  activatePerIp: 5,
  activateTotal: 30,
  activateWindowMs: 15 * 60_000,
  /** Códigos TOTP errados por usuário. Depois disso, 429 até a janela virar, mesmo com o código certo. */
  totpFailures: 5,
  totpWindowMs: 15 * 60_000,
};

/** Só o formato; o conteúdo de `code` e `totp` nunca volta na resposta, nem nos `issues` de erro. */
const CodeBody = z.object({ code: z.string().max(64) });
const TotpField = z.string().max(16);

function parseOr400<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, 'Requisição inválida');
  return r.data;
}

const tooMany = (waitS: number, what: string) =>
  new HttpError(429, `Muitas tentativas de ${what}. Tente de novo em ${waitS} s.`, { 'retry-after': String(waitS) });

/**
 * Área de desenvolvedor. `GET /admin/me` responde a qualquer conta; o resto exige o papel (403 sem ele). Toda mudança
 * exige também um código TOTP válido e ainda não usado: um token de aparelho roubado não basta.
 */
export function registerAdminRoutes(app: FastifyInstance, authOf: Auth, clientIp: (req: FastifyRequest) => string) {
  const perUser = fixedWindowLimiter(ADMIN_RATE.perUser, ADMIN_RATE.windowMs);
  const perIp = fixedWindowLimiter(ADMIN_RATE.perIp, ADMIN_RATE.windowMs);
  const activateIp = fixedWindowLimiter(ADMIN_RATE.activatePerIp, ADMIN_RATE.activateWindowMs);
  const activateAll = fixedWindowLimiter(ADMIN_RATE.activateTotal, ADMIN_RATE.activateWindowMs);
  const totpFails = new Map<string, { count: number; resetAt: number }>();

  /** Autentica e aplica o limite geral de `/admin`. */
  function caller(req: FastifyRequest): string {
    const ipWait = perIp(ipKey(clientIp(req)));
    if (ipWait) throw tooMany(ipWait, 'acesso à área de desenvolvedor');
    const { userId } = authOf(req);
    const wait = perUser(userId);
    if (wait) throw tooMany(wait, 'acesso à área de desenvolvedor');
    return userId;
  }

  function requireDeveloper(req: FastifyRequest): string {
    const userId = caller(req);
    if (!developer(userId)) throw new HttpError(403, 'Esta conta não tem o papel de desenvolvedor');
    return userId;
  }

  /**
   * Confere o TOTP com o limite de erros por usuário. `confirming` é a confirmação do cadastro; sem ele, a semente
   * precisa estar confirmada.
   */
  function checkTotp(userId: string, code: unknown, confirming = false): void {
    if (!confirming && !developer(userId)?.totp) throw new HttpError(403, 'Cadastre o autenticador antes de fazer mudanças');
    const now = Date.now();
    const f = totpFails.get(userId);
    if (f && f.resetAt > now && f.count >= ADMIN_RATE.totpFailures) throw tooMany(Math.ceil((f.resetAt - now) / 1000), 'código do autenticador');
    const parsed = TotpField.safeParse(code);
    if (parsed.success && verifyTotp(userId, parsed.data, { confirming, now })) return;
    if (!f || f.resetAt <= now) totpFails.set(userId, { count: 1, resetAt: now + ADMIN_RATE.totpWindowMs });
    else f.count++;
    throw new HttpError(403, 'Código do autenticador inválido ou já usado');
  }

  app.get('/admin/me', async (req) => {
    const userId = caller(req);
    const dev = developer(userId);
    return { userId, developer: dev !== null, totp: dev?.totp ?? false, activationPending: activationPending() };
  });

  app.post('/admin/activate', async (req) => {
    const userId = caller(req);
    const wait = activateIp(ipKey(clientIp(req))) ?? activateAll('*');
    if (wait) throw tooMany(wait, 'ativação');
    const { code } = parseOr400(CodeBody, req.body);
    const r = activate(userId, code);
    // Mesma resposta para código errado, já usado ou servidor que já tem desenvolvedor.
    if (!r) throw new HttpError(403, 'Código de ativação inválido ou já usado');
    req.log.info('Conta ativada como desenvolvedora pelo código de ativação');
    return { secret: r.secret, otpauthUrl: otpauthUrl(r.secret, userId.slice(0, 8)) };
  });

  // Semente nova enquanto o autenticador não foi confirmado.
  app.post('/admin/totp/setup', async (req) => {
    const userId = requireDeveloper(req);
    const r = resetPendingTotp(userId);
    if (!r) throw new HttpError(409, 'O autenticador já está cadastrado');
    return { secret: r.secret, otpauthUrl: otpauthUrl(r.secret, userId.slice(0, 8)) };
  });

  app.post('/admin/totp/confirm', async (req) => {
    const userId = requireDeveloper(req);
    if (developer(userId)!.totp) throw new HttpError(409, 'O autenticador já está cadastrado');
    checkTotp(userId, (req.body as { totp?: unknown } | undefined)?.totp, true);
    return { totp: true };
  });

  app.get('/admin/settings', async (req) => {
    requireDeveloper(req);
    return { settings: listSettings() };
  });

  app.put('/admin/settings/:key', async (req) => {
    const userId = requireDeveloper(req);
    const { key } = z.object({ key: z.string().max(64) }).parse(req.params);
    if (!isSettingKey(key)) throw new HttpError(404, 'Ajuste não encontrado');
    const b = parseOr400(z.object({ value: z.number().nullable(), totp: z.unknown().optional() }), req.body);
    const view = listSettings().find((s) => s.key === key)!;
    if (b.value !== null && !(Number.isInteger(b.value) && b.value >= view.min && b.value <= view.max)) {
      throw new HttpError(400, `Valor fora dos limites: inteiro de ${view.min} a ${view.max}`);
    }
    checkTotp(userId, b.totp);
    transaction(() => {
      const r = writeSetting(key, b.value)!;
      logChange(userId, b.value === null ? 'setting.reset' : 'setting.set', key, String(r.old), String(r.next));
    });
    return { setting: listSettings().find((s) => s.key === key) };
  });

  app.get('/admin/log', async (req) => {
    requireDeveloper(req);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().positive().optional() }).parse(req.query);
    return { entries: listLog(q.limit, q.before) };
  });

  app.get('/admin/developers', async (req) => {
    requireDeveloper(req);
    return { developers: listDevelopers() };
  });

  app.put('/admin/developers/:userId', async (req) => {
    const actor = requireDeveloper(req);
    const { userId } = z.object({ userId: z.string().uuid() }).parse(req.params);
    const b = parseOr400(z.object({ developer: z.boolean(), totp: z.unknown().optional() }), req.body);
    // As recusas que não dependem do código vêm antes dele, para não gastar o código à toa.
    const target = developer(userId);
    if (b.developer && !target && !userExists(userId)) throw new HttpError(404, 'Conta não encontrada');
    if (!b.developer && !target) throw new HttpError(404, 'Esta conta não tem o papel de desenvolvedor');
    if (!b.developer && developerCount() === 1) throw new HttpError(409, 'Não dá para tirar o papel do último desenvolvedor');
    checkTotp(actor, b.totp);
    if (b.developer) grantRole(actor, userId);
    else {
      const r = revokeRole(actor, userId);
      if (r === 'not_found') throw new HttpError(404, 'Esta conta não tem o papel de desenvolvedor');
      if (r === 'last') throw new HttpError(409, 'Não dá para tirar o papel do último desenvolvedor');
    }
    return { developers: listDevelopers() };
  });
}
