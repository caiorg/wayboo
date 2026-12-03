/**
 * Simula trânsito ao vivo num trecho: cria usuários sintéticos com opt-in que percorrem o trecho devagar e enviam
 * amostras de GPS atuais, como o app durante a navegação. Fala só HTTP, então roda contra qualquer API.
 *
 *   bun run simulate-live --api https://minha-api.example --from lat,lon --to lat,lon [--users 3] [--minutes 15]
 *     [--slowdown 2.5] [--tz America/Sao_Paulo] [--state .simulate-live.json]
 *   bun run simulate-live --cleanup [--state .simulate-live.json]
 *
 * A API só publica um trecho com o mínimo de usuários (`liveTrafficMinUsers`, padrão 3, piso 2). Com `--users 2`, o
 * servidor precisa do mínimo em 2, o que só serve em servidor de teste (ver docs/privacidade.md).
 * Os tokens dos usuários criados ficam no arquivo de `--state`, e `--cleanup` apaga tudo deles pela API (`DELETE /me`).
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { LIVE_MIN_USERS } from '@wayboo/core';
import {
  apiClient,
  cleanupUsers,
  enableOptIn,
  joinCoordArgs,
  parseSimOptions,
  registerUser,
  seededRandom,
  SimDriver,
  StateSchema,
  type SimState,
} from './live-sim';

const { values } = parseArgs({
  args: joinCoordArgs(process.argv.slice(2)),
  options: {
    api: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    users: { type: 'string', default: '3' },
    minutes: { type: 'string', default: '15' },
    slowdown: { type: 'string', default: '2.5' },
    tz: { type: 'string', default: 'America/Sao_Paulo' },
    state: { type: 'string', default: '.simulate-live.json' },
    cleanup: { type: 'boolean', default: false },
  },
});

const TICK_MS = 15_000;
const statePath = values.state!;

/** Lê e valida o estado; um arquivo inválido fica como está e nada é chamado na API. */
function readState(): SimState {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    json = null;
  }
  const r = StateSchema.safeParse(json);
  if (!r.success) throw new Error(`${statePath} não é um estado do simulate-live válido; nada foi apagado.`);
  return r.data;
}
/** `exclusive` cria o arquivo só se ele não existe: duas simulações com o mesmo `--state` não sobrescrevem os tokens uma da outra. */
const writeState = (s: SimState, exclusive = false) =>
  writeFileSync(statePath, JSON.stringify(s, null, 2), { mode: 0o600, flag: exclusive ? 'wx' : 'w' });

async function cleanup(): Promise<void> {
  if (!existsSync(statePath)) {
    console.log(`Nada para apagar: ${statePath} não existe.`);
    return;
  }
  const state = readState();
  const failed = await cleanupUsers(apiClient(state.api), state.users);
  if (failed.length) {
    writeState({ ...state, users: state.users.filter((u) => failed.includes(u.userId)) });
    throw new Error(`Falhou ao apagar ${failed.length} usuário(s); ${statePath} ficou com eles para tentar de novo.`);
  }
  rmSync(statePath);
  console.log(`${state.users.length} usuário(s) sintético(s) apagado(s) em ${state.api}.`);
}

async function simulate(): Promise<void> {
  const { api: apiUrl, from, to, users, minutes, slowdown, tz } = parseSimOptions(values);
  if (users < LIVE_MIN_USERS) {
    console.warn(`Com ${users} usuários, o servidor precisa do mínimo em ${users} (LIVE_TRAFFIC_MIN_USERS ou liveTrafficMinUsers na área de desenvolvedor; só em servidor de teste).`);
  }
  const state: SimState = { api: apiUrl, users: [] };
  try {
    writeState(state, true);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${statePath} já existe: rode --cleanup antes de outra simulação.`);
    throw e;
  }

  const api = apiClient(apiUrl);
  const drivers: SimDriver[] = [];
  for (let i = 0; i < users; i++) {
    const user = await registerUser(api);
    state.users.push(user);
    writeState(state);
    await enableOptIn(api, user);
    drivers.push(await SimDriver.create(api, user, { from, to, timeZone: tz, slowdown, random: seededRandom(i + 1) }, drivers[0]?.route));
  }
  const route = drivers[0]!.route;
  console.log(
    `${users} motorista(s) no trecho de ${(route.distanceM / 1000).toFixed(1)} km, ${slowdown}x o tempo do roteador ` +
      `(${((route.baseDurationS * slowdown) / 60).toFixed(1)} min por volta). Ctrl+C para parar.`,
  );

  let stop = false;
  let wake = () => {};
  process.once('SIGINT', () => {
    stop = true;
    wake();
  });
  const end = Date.now() + minutes * 60_000;
  while (!stop && Date.now() < end) {
    const now = Date.now();
    const sent = await Promise.all(drivers.map((d) => d.tick(now)));
    console.log(`${new Date(now).toISOString().slice(11, 19)} ${sent.reduce((a, b) => a + b, 0)} amostras enviadas`);
    // Ctrl+C durante o envio: `wake` ainda não aponta para esta espera.
    if (stop) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(TICK_MS, Math.max(0, end - Date.now())));
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
  console.log(`\nFim. As medidas ao vivo vencem em 15 min. Para apagar os usuários e as viagens: bun run simulate-live --cleanup --state ${statePath}`);
}

await (values.cleanup ? cleanup() : simulate());
