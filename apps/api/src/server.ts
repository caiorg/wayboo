import { liveWindowMs } from './admin/settings';
import { ensureActivationCode } from './admin/store';
import { buildApp } from './app';
import { llm } from './ai/providers';
import { config } from './config';
import { purgeExpiredTraces } from './db';

const app = await buildApp();
await app.listen({ port: config.port, host: config.host });
app.log.info(`IA: ${llm ? `${llm.name} / ${llm.model}` : 'desativada (modo regras)'}`);

// Único segredo que vai para o log, de propósito: é assim que quem sobe o servidor recebe o primeiro acesso de
// desenvolvedor. Vale uma vez e é trocado a cada subida. Ver docs/self-host.md.
const activationCode = ensureActivationCode();
if (activationCode) {
  app.log.warn(
    `Nenhum desenvolvedor cadastrado. Código de ativação de uso único: ${activationCode}. Digite no app, na área de desenvolvedor (toque 7 vezes na versão em Ajustes > Sobre).`,
  );
}

/** Retenção dos rastros GPS: roda ao subir e a cada hora. */
const RETENTION_SWEEP_MS = 3_600_000;
function sweepTraces() {
  try {
    const r = purgeExpiredTraces(config.gpsRetentionHours * 3_600_000, Date.now(), liveWindowMs());
    if (r.samples || r.plans || r.alerts || r.routineRoutes || r.liveObservations) {
      app.log.info(
        `Retenção: ${r.samples} pontos GPS, ${r.plans} planos, ${r.alerts} alertas, ${r.routineRoutes} rotas de rotina e ${r.liveObservations} medidas ao vivo apagados`,
      );
    }
  } catch (e) {
    app.log.error(e, 'Falha na rotina de retenção dos rastros GPS');
  }
}
sweepTraces();
setInterval(sweepTraces, RETENTION_SWEEP_MS).unref();
