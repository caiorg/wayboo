import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  module: null as { activate: ReturnType<typeof vi.fn>; deactivate: ReturnType<typeof vi.fn> } | null,
}));

vi.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => (name === 'VoiceAudioSession' ? native.module : null),
}));

async function load() {
  vi.resetModules();
  return import('../src/lib/voiceAudioSession');
}

describe('voiceAudioSession', () => {
  beforeEach(() => {
    native.module = null;
  });

  it('sem módulo nativo (Android, web, Expo Go) não faz nada', async () => {
    const { activateVoiceAudio, deactivateVoiceAudio } = await load();
    await expect(activateVoiceAudio()).resolves.toBeUndefined();
    await expect(deactivateVoiceAudio()).resolves.toBeUndefined();
  });

  it('chama o módulo nativo do iOS', async () => {
    native.module = { activate: vi.fn(async () => {}), deactivate: vi.fn(async () => {}) };
    const { activateVoiceAudio, deactivateVoiceAudio } = await load();
    await activateVoiceAudio();
    await deactivateVoiceAudio();
    expect(native.module.activate).toHaveBeenCalledTimes(1);
    expect(native.module.deactivate).toHaveBeenCalledTimes(1);
  });

  it('falha do sistema não chega à navegação', async () => {
    native.module = {
      activate: vi.fn(async () => Promise.reject(new Error('cannotStartPlaying'))),
      deactivate: vi.fn(async () => Promise.reject(new Error('isBusy'))),
    };
    const { activateVoiceAudio, deactivateVoiceAudio } = await load();
    await expect(activateVoiceAudio()).resolves.toBeUndefined();
    await expect(deactivateVoiceAudio()).resolves.toBeUndefined();
  });
});
