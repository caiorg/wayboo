import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  app = await buildApp({ logger: false });
});
afterAll(() => app.close());

const post = (payload: string, contentType = 'application/json') =>
  app.inject({ method: 'POST', url: '/plan', headers: { 'content-type': contentType }, payload });

describe('erros 4xx do Fastify', () => {
  it('JSON malformado responde 400', async () => {
    const res = await post('{"origin":');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Requisição inválida' });
  });

  it('corpo acima de 2 MB responde 413', async () => {
    const res = await post(JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024) }));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: 'Corpo da requisição grande demais' });
  });

  it('content-type sem parser responde 415', async () => {
    const res = await post('a=1', 'application/x-www-form-urlencoded');
    expect(res.statusCode).toBe(415);
    expect(res.json()).toEqual({ error: 'Tipo de conteúdo não suportado' });
  });
});
