/**
 * Simula trânsito ao vivo num trecho: cria usuários sintéticos com opt-in que percorrem o trecho devagar e enviam
 * amostras de GPS atuais, como o app durante a navegação. Fala só HTTP, então roda contra qualquer API.
 *
 *   bun run simulate-live --api https://minha-api.example --from lat,lon --to lat,lon [--users 3] [--minutes 15]
 *     [--slowdown 2.5] [--tz America/Sao_Paulo] [--state .simulate-live.json]
 *   bun run simulate-live --cleanup [--state .simulate-live.json]
 *
 * A API só publica um trecho com `LIVE_TRAFFIC_MIN_USERS` usuários (padrão 3, mínimo 2). Com `--users 2`, o servidor
 * precisa de `LIVE_TRAFFIC_MIN_USERS=2`, o que só serve em servidor de teste (ver docs/privacidade.md).
 * Os tokens dos usuários criados ficam no arquivo de `--state`, e `--cleanup` apaga tudo deles pela API (`DELETE /me`).
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { LIVE_MIN_USERS } from '@wayboo/core';
import { apiClient, cleanupUsers, enableOptIn, joinCoordArgs, parseLatLon, seededRandom, registerUser, SimDriver, type SimUser } from './live-sim';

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

interface State {
  api: string;
  users: SimUser[];
}

const TICK_MS = 15_000;
const statePath = values.state!;
const readState = (): State => JSON.parse(readFileSync(statePath, 'utf8')) as State;
const writeState = (s: State) => writeFileSync(statePath, JSON.stringify(s, null, 2), { mode: 0o600 });

function positive(name: string, raw: string, integer = false): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || (integer && !Number.isInteger(n))) throw new Error(`--${name} inválido: ${raw}`);
  return n;
}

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
  if (!values.api || !values.from || !values.to) throw new Error('Informe --api <url>, --from lat,lon e --to lat,lon.');
  if (existsSync(statePath)) throw new Error(`${statePath} já existe: rode --cleanup antes de outra simulação.`);
  const from = parseLatLon(values.from, '--from');
  const to = parseLatLon(values.to, '--to');
  const users = positive('users', values.users!, true);
  if (users < 2) throw new Error('--users precisa ser 2 ou mais: a API nunca publica um trecho com um só usuário.');
  const durationMs = positive('minutes', values.minutes!) * 60_000;
  const slowdown = positive('slowdown', values.slowdown!);
  if (slowdown <= 1) throw new Error('--slowdown precisa ser maior que 1 para o trecho aparecer lento.');
  if (users < LIVE_MIN_USERS) {
    console.warn(`Com ${users} usuários, o servidor precisa de LIVE_TRAFFIC_MIN_USERS=${users} (só em servidor de teste).`);
  }

  const api = apiClient(values.api);
  const state: State = { api: values.api, users: [] };
  const drivers: SimDriver[] = [];
  for (let i = 0; i < users; i++) {
    const user = await registerUser(api);
    state.users.push(user);
    writeState(state);
    await enableOptIn(api, user);
    drivers.push(await SimDriver.create(api, user, { from, to, timeZone: values.tz!, slowdown, random: seededRandom(i + 1) }, drivers[0]?.route));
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
  const end = Date.now() + durationMs;
  while (!stop && Date.now() < end) {
    const now = Date.now();
    const sent = await Promise.all(drivers.map((d) => d.tick(now)));
    console.log(`${new Date(now).toISOString().slice(11, 19)} ${sent.reduce((a, b) => a + b, 0)} amostras enviadas`);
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
