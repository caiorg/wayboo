import { isIP, isIPv6 } from 'node:net';
import { compile } from '@fastify/proxy-addr';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

/** Um IP só, sem lista: com duas ocorrências do cabeçalho o Node junta os valores com vírgula, e aí não vale. */
const HeaderIp = z
  .string()
  .trim()
  .refine((v) => isIP(v) !== 0);

/**
 * IP do cliente para os limites. Com `header`, vale o IP desse cabeçalho, mas só se quem conecta é um proxy de `trust`:
 * vindo de outro endereço, o cabeçalho pode ter sido forjado. Sem cabeçalho ou com valor que não é IP, vale `req.ip`.
 */
export function clientIpOf(trust: false | string[], header: string | undefined): (req: FastifyRequest) => string {
  if (!trust || !header) return (req) => req.ip;
  const trusted = compile(trust);
  return (req) => {
    const peer = req.socket.remoteAddress;
    const ip = peer && trusted(peer, 0) ? HeaderIp.safeParse(req.headers[header]) : undefined;
    return ip?.success ? ip.data : req.ip;
  };
}

/**
 * Chave do limite por IP. IPv4 entra inteiro. IPv6 entra pelo /64, porque um cliente costuma receber o /64 inteiro e
 * trocar de endereço dentro dele sem custo.
 */
export function ipKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const [head = '', tail = ''] = ip.split('%')[0]!.split('::');
  // Grupos de 16 bits; o IPv4 embutido no fim (`::ffff:1.2.3.4`) vira dois.
  const groups = (s: string) =>
    (s ? s.split(':') : []).flatMap((g) => {
      if (!g.includes('.')) return [parseInt(g, 16)];
      const [a, b, c, d] = g.split('.').map(Number);
      return [(a! << 8) | b!, (c! << 8) | d!];
    });
  const h = groups(head);
  const t = groups(tail);
  const full = [...h, ...Array<number>(8 - h.length - t.length).fill(0), ...t];
  // IPv4 mapeado (`::ffff:0:0/96`) em qualquer grafia conta como o IPv4.
  if (full.slice(0, 5).every((g) => g === 0) && full[5] === 0xffff) {
    return [full[6]! >> 8, full[6]! & 255, full[7]! >> 8, full[7]! & 255].join('.');
  }
  return `${full
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

/**
 * Janela fixa em memória: até `max` chamadas por chave a cada `windowMs`. Devolve `null` se a chamada passa, ou os
 * segundos até a janela virar. As janelas vencidas são apagadas uma vez por janela, então a memória acompanha o número
 * de chaves vistas numa janela.
 */
export function fixedWindowLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  let sweepAt = 0;
  return (key: string): number | null => {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [k, h] of hits) if (h.resetAt <= now) hits.delete(k);
      sweepAt = now + windowMs;
    }
    let h = hits.get(key);
    if (!h || h.resetAt <= now) {
      h = { count: 0, resetAt: now + windowMs };
      hits.set(key, h);
    }
    h.count++;
    return h.count <= max ? null : Math.ceil((h.resetAt - now) / 1000);
  };
}

/**
 * Fila que libera no máximo uma chamada a cada `intervalMs`, somando todos os pedidos do processo. A vez vai para a
 * menor `priority` e, entre iguais, para quem chegou antes. `acquire` resolve `true` quando a vez chega e `false` se ela
 * não chegaria em `maxWaitMs`: quem desiste sai da fila e não ocupa a vez de ninguém. Se a espera estimada na entrada já
 * passa do prazo, resolve `false` na hora.
 */
export function spacingQueue(intervalMs: number) {
  interface Waiter {
    priority: number;
    /** Instante (`Date.now()`) depois do qual a vez não vale mais, mesmo com o timer atrasado. */
    deadline: number;
    resolve: (ok: boolean) => void;
    expire: ReturnType<typeof setTimeout>;
  }
  const queue: Waiter[] = [];
  let lastAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const leave = (w: Waiter, ok: boolean) => {
    const i = queue.indexOf(w);
    if (i >= 0) queue.splice(i, 1);
    clearTimeout(w.expire);
    w.resolve(ok);
  };

  /** Timer atrasado: quem passou do prazo sai sem gastar a vez nem contar na espera dos outros. */
  const dropExpired = (now: number) => {
    for (const w of queue.filter((q) => q.deadline < now)) leave(w, false);
  };

  function drain() {
    timer = null;
    const now = Date.now();
    dropExpired(now);
    const next = queue[0];
    if (!next) return;
    const wait = lastAt + intervalMs - now;
    if (wait > 0) {
      timer = setTimeout(drain, wait);
      return;
    }
    lastAt = now;
    leave(next, true);
    if (queue.length) timer = setTimeout(drain, intervalMs);
  }

  return {
    acquire(priority: number, maxWaitMs: number): Promise<boolean> {
      const now = Date.now();
      dropExpired(now);
      const ahead = queue.filter((w) => w.priority <= priority).length;
      const wait = Math.max(0, lastAt + intervalMs - now) + ahead * intervalMs;
      if (wait > maxWaitMs) return Promise.resolve(false);
      if (wait === 0) {
        lastAt = now;
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        // A vez e o prazo podem cair no mesmo instante; aí vale a vez, porque a espera não passou do prazo.
        const expire = () => {
          const t = Date.now();
          if (queue[0] !== w || lastAt + intervalMs > t || t > w.deadline) return leave(w, false);
          if (timer) clearTimeout(timer);
          drain();
        };
        const w: Waiter = { priority, deadline: now + maxWaitMs, resolve, expire: setTimeout(expire, maxWaitMs) };
        const at = queue.findIndex((q) => q.priority > priority);
        queue.splice(at < 0 ? queue.length : at, 0, w);
        timer ??= setTimeout(drain, Math.max(0, lastAt + intervalMs - now));
      });
    },
    /** Chamadas esperando a vez. */
    get waiting() {
      return queue.length;
    },
  };
}
