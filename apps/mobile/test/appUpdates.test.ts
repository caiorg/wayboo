import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aboutInfo, applyUpdate, findUpdate, updateView } from '../src/lib/appUpdates';

const rn = vi.hoisted(() => ({ Platform: { OS: 'android' } }));
vi.mock('react-native', () => rn);
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '0.1.0' } } }));

const updates = vi.hoisted(() => ({
  isEnabled: true,
  runtimeVersion: 'abc123' as string | null,
  channel: 'preview' as string | null,
  isEmbeddedLaunch: false,
  updateId: 'u-1' as string | null,
  createdAt: new Date('2026-12-03T15:30:00Z') as Date | null,
  isEmergencyLaunch: false,
  emergencyLaunchReason: null as string | null,
  checkForUpdateAsync: vi.fn(),
  fetchUpdateAsync: vi.fn(),
  reloadAsync: vi.fn(),
  UpdateCheckResultNotAvailableReason: {
    NO_UPDATE_AVAILABLE_ON_SERVER: 'noUpdateAvailableOnServer',
    UPDATE_PREVIOUSLY_FAILED: 'updatePreviouslyFailed',
  },
}));
vi.mock('expo-updates', () => updates);

const base = { ...updates };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(updates, base);
  rn.Platform.OS = 'android';
});

describe('aboutInfo', () => {
  it('build com EAS Update mostra runtime, canal, origem, id e data', () => {
    const info = aboutInfo(false);
    expect(info.version).toBe('0.1.0');
    expect(info.canCheck).toBe(true);
    expect(info.note).toBeNull();
    expect(info.rows.map((r) => [r.label, r.value])).toEqual([
      ['Runtime', 'abc123'],
      ['Canal', 'preview'],
      ['Código em uso', 'Update baixado'],
      ['Id do update', 'u-1'],
      ['Publicado em', new Date('2026-12-03T15:30:00Z').toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })],
    ]);
  });

  it('JS embutido aparece como tal', () => {
    updates.isEmbeddedLaunch = true;
    expect(aboutInfo(false).rows.find((r) => r.label === 'Código em uso')?.value).toBe('Embutido no app');
  });

  it('abertura de emergência explica o motivo', () => {
    updates.isEmergencyLaunch = true;
    updates.emergencyLaunchReason = 'bundle corrompido';
    expect(aboutInfo(false).note).toBe('O último update falhou ao abrir e o app voltou ao código embutido: bundle corrompido');
  });

  it('na web mostra só a versão, sem botão', () => {
    rn.Platform.OS = 'web';
    expect(aboutInfo(false)).toEqual({ version: '0.1.0', rows: [], note: expect.stringContaining('web'), canCheck: false });
  });

  it('em desenvolvimento mostra só a versão, sem botão', () => {
    expect(aboutInfo(true)).toEqual({ version: '0.1.0', rows: [], note: expect.stringContaining('Metro'), canCheck: false });
  });

  it('updates desligados por falha mantêm o motivo da emergência', () => {
    updates.isEnabled = false;
    updates.isEmergencyLaunch = true;
    updates.emergencyLaunchReason = 'falha no armazenamento';
    expect(aboutInfo(false)).toMatchObject({ canCheck: false, note: expect.stringContaining('falha no armazenamento') });
  });

  it('updates desligados mostram o runtime e escondem o botão', () => {
    updates.isEnabled = false;
    const info = aboutInfo(false);
    expect(info.rows.map((r) => r.label)).toEqual(['Runtime']);
    expect(info.canCheck).toBe(false);
  });
});

describe('findUpdate', () => {
  it('sem novidade no canal', async () => {
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false, isRollBackToEmbedded: false, reason: 'noUpdateAvailableOnServer' });
    expect(await findUpdate()).toEqual({ status: 'none', message: 'O app já está na versão mais recente do canal.' });
    expect(updates.fetchUpdateAsync).not.toHaveBeenCalled();
  });

  it('update que já falhou neste aparelho é explicado', async () => {
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false, isRollBackToEmbedded: false, reason: 'updatePreviouslyFailed' });
    expect(await findUpdate()).toMatchObject({ status: 'none', message: expect.stringContaining('já falhou') });
  });

  it('update novo é baixado e fica pronto para reiniciar', async () => {
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true, isRollBackToEmbedded: false });
    updates.fetchUpdateAsync.mockResolvedValue({ isNew: true, isRollBackToEmbedded: false });
    expect(await findUpdate()).toEqual({ status: 'ready', message: 'Atualização baixada. Reinicie o app para aplicar.' });
    expect(updates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
  });

  it('volta ao código embutido quando o canal manda', async () => {
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false, isRollBackToEmbedded: true });
    updates.fetchUpdateAsync.mockResolvedValue({ isNew: false, isRollBackToEmbedded: true });
    expect(await findUpdate()).toMatchObject({ status: 'ready', message: expect.stringContaining('código embutido') });
  });

  it('download sem novidade não oferece reinício', async () => {
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true, isRollBackToEmbedded: false });
    updates.fetchUpdateAsync.mockResolvedValue({ isNew: false, isRollBackToEmbedded: false });
    expect(await findUpdate()).toMatchObject({ status: 'none' });
  });

  it('falha na consulta vira erro com o motivo', async () => {
    updates.checkForUpdateAsync.mockRejectedValue(new Error('Network request failed'));
    expect(await findUpdate()).toEqual({ status: 'error', message: 'Não foi possível procurar atualização. Network request failed' });
  });

  it('falha no download vira erro', async () => {
    updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true, isRollBackToEmbedded: false });
    updates.fetchUpdateAsync.mockRejectedValue(new Error('timeout'));
    expect(await findUpdate()).toMatchObject({ status: 'error', message: expect.stringContaining('timeout') });
  });
});

describe('applyUpdate', () => {
  it('reinicia no update baixado', async () => {
    updates.reloadAsync.mockResolvedValue(undefined);
    expect(await applyUpdate()).toEqual({ status: 'restarting' });
    expect(updates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it('falha ao reiniciar vira erro', async () => {
    updates.reloadAsync.mockRejectedValue(new Error('sem runtime'));
    expect(await applyUpdate()).toEqual({ status: 'error', message: 'Não foi possível reiniciar. Feche e abra o app. sem runtime' });
  });
});

describe('updateView', () => {
  const READY = 'Atualização baixada. Reinicie o app para aplicar.';

  it('sem pendência, procura', () => {
    expect(updateView({ status: 'idle' }, false)).toEqual({ action: 'check', loading: false, message: null, error: false });
  });

  it('consultando mostra carregamento, mesmo com update pendente', () => {
    expect(updateView({ status: 'checking' }, true)).toEqual({ action: 'check', loading: true, message: null, error: false });
  });

  it('update baixado na abertura já oferece reiniciar', () => {
    expect(updateView({ status: 'idle' }, true)).toEqual({ action: 'apply', loading: false, message: READY, error: false });
  });

  it('erro na consulta mantém o update pendente aplicável e mostra o erro', () => {
    expect(updateView({ status: 'error', message: 'Falhou.' }, true)).toEqual({ action: 'apply', loading: false, message: 'Falhou.', error: true });
  });

  it('erro sem pendência volta a procurar', () => {
    expect(updateView({ status: 'error', message: 'Falhou.' }, false)).toMatchObject({ action: 'check', error: true });
  });

  it('sem novidade com update pendente diz que o baixado está pronto', () => {
    expect(updateView({ status: 'none', message: 'Nada novo.' }, true)).toMatchObject({ action: 'apply', message: READY });
  });

  it('sem novidade e sem pendência mostra a mensagem da consulta', () => {
    expect(updateView({ status: 'none', message: 'Nada novo.' }, false)).toMatchObject({ action: 'check', message: 'Nada novo.' });
  });

  it('reiniciando mostra carregamento no botão de aplicar', () => {
    expect(updateView({ status: 'restarting' }, false)).toMatchObject({ action: 'apply', loading: true });
  });
});
