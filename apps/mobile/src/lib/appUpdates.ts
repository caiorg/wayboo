import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { Platform } from 'react-native';

export type AboutRow = { label: string; value: string; mono?: boolean };

export type AboutInfo = {
  version: string;
  /** Linhas abaixo da versão; vazias onde o EAS Update não se aplica. */
  rows: AboutRow[];
  /** Explica por que faltam dados ou o botão: web, desenvolvimento, updates desligados, abertura de emergência. */
  note: string | null;
  canCheck: boolean;
};

const when = (d: Date) => d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

/** `dev`: o JS vem do Metro (`__DEV__`). Parâmetro para os testes, que rodam fora do bundle. */
export function aboutInfo(dev: boolean = typeof __DEV__ !== 'undefined' && __DEV__): AboutInfo {
  const version = Constants.expoConfig?.version ?? '?';
  // Na web o módulo de updates se diz ativo, mas o site sempre serve o build mais recente.
  if (Platform.OS === 'web') return { version, rows: [], note: 'Na web, o app carrega a versão publicada no site a cada abertura.', canCheck: false };
  if (dev) return { version, rows: [], note: 'Em desenvolvimento, o código vem do Metro e o EAS Update não se aplica.', canCheck: false };
  const runtime: AboutRow[] = Updates.runtimeVersion ? [{ label: 'Runtime', value: Updates.runtimeVersion, mono: true }] : [];
  // Falha de armazenamento no Android desliga os updates e marca emergência: o motivo vale nos dois casos.
  const emergency = Updates.isEmergencyLaunch
    ? `O último update falhou ao abrir e o app voltou ao código embutido${Updates.emergencyLaunchReason ? `: ${Updates.emergencyLaunchReason}` : '.'}`
    : null;
  if (!Updates.isEnabled) return { version, rows: runtime, note: emergency ?? 'Atualizações desativadas neste build. O app roda o código embutido.', canCheck: false };
  const rows: AboutRow[] = [
    ...runtime,
    { label: 'Canal', value: Updates.channel ?? 'nenhum' },
    { label: 'Código em uso', value: Updates.isEmbeddedLaunch ? 'Embutido no app' : 'Update baixado' },
  ];
  if (Updates.updateId) rows.push({ label: 'Id do update', value: Updates.updateId, mono: true });
  if (Updates.createdAt) rows.push({ label: 'Publicado em', value: when(Updates.createdAt) });
  return { version, rows, note: emergency, canCheck: true };
}

export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'none'; message: string }
  | { status: 'ready'; message: string }
  | { status: 'restarting' }
  | { status: 'error'; message: string };

const READY = 'Atualização baixada. Reinicie o app para aplicar.';
const ROLLBACK = 'O canal voltou ao código embutido no app. Reinicie para aplicar.';

const reason = (e: unknown) => (e instanceof Error && e.message ? ` ${e.message}` : '');

export type UpdateView = { action: 'check' | 'apply'; loading: boolean; message: string | null; error: boolean };

/**
 * O que o card mostra. `pending`: há update baixado sem aplicar (o da abertura, por exemplo). Ele continua
 * aplicável depois de uma consulta sem novidade ou com erro, porque a falha da consulta não descarta o download.
 */
export function updateView(state: UpdateState, pending: boolean): UpdateView {
  const apply = state.status === 'ready' || state.status === 'restarting' || (pending && state.status !== 'checking');
  // Com update pendente, "sem novidade" quer dizer que o baixado já é o mais recente: vale a mensagem de pronto.
  const message = state.status === 'error' || state.status === 'ready' ? state.message : apply ? READY : 'message' in state ? state.message : null;
  return {
    action: apply ? 'apply' : 'check',
    loading: state.status === 'checking' || state.status === 'restarting',
    message,
    error: state.status === 'error',
  };
}

/** Consulta o canal e, havendo novidade, já baixa. Nunca rejeita: o erro vira estado. */
export async function findUpdate(): Promise<UpdateState> {
  try {
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable && !check.isRollBackToEmbedded) {
      return {
        status: 'none',
        message:
          check.reason === Updates.UpdateCheckResultNotAvailableReason.UPDATE_PREVIOUSLY_FAILED
            ? 'O update mais recente do canal já falhou neste aparelho e foi ignorado.'
            : 'O app já está na versão mais recente do canal.',
      };
    }
    const fetched = await Updates.fetchUpdateAsync();
    if (fetched.isRollBackToEmbedded) return { status: 'ready', message: ROLLBACK };
    if (!fetched.isNew) return { status: 'none', message: 'O app já está na versão mais recente do canal.' };
    return { status: 'ready', message: READY };
  } catch (e) {
    return { status: 'error', message: `Não foi possível procurar atualização.${reason(e)}` };
  }
}

/** Reinicia no update baixado. Se resolver, o app recarrega logo depois; só a falha volta como estado. */
export async function applyUpdate(): Promise<UpdateState> {
  try {
    await Updates.reloadAsync();
    return { status: 'restarting' };
  } catch (e) {
    return { status: 'error', message: `Não foi possível reiniciar. Feche e abra o app.${reason(e)}` };
  }
}
