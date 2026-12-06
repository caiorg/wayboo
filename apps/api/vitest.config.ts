import { defineConfig } from 'vitest/config';

// `config.ts` e `db.ts` leem o ambiente ao serem importados: cada arquivo de teste começa com um banco vazio em memória.
// Sem consulta ao Photon nos testes; `holidays.test.ts` liga em `config`. O Valhalla de teste não é o público da FOSSGIS, então
// a fila de 1 req/s fica desligada; `routing.test.ts` liga com `VALHALLA_MAX_RPS`.
export default defineConfig({
  test: { env: { DB_PATH: ':memory:', AI_PROVIDER: 'none', REGIONAL_HOLIDAYS: 'off', VALHALLA_URL: 'http://valhalla.test' }, setupFiles: ['./test/setup.ts'] },
});
