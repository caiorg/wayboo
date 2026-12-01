import { requireOptionalNativeModule } from 'expo';

interface VoiceAudioSessionModule {
  activate(): Promise<void>;
  deactivate(): Promise<void>;
}

/** Só existe no iOS com development build (`modules/voice-audio-session`). No Android, na web e no Expo Go é null. */
const native = requireOptionalNativeModule<VoiceAudioSessionModule>('VoiceAudioSession');

/**
 * Antes de cada fala: no iOS, ativa a sessão de áudio que mantém a voz com a tela bloqueada e abaixa a música.
 * Uma falha não impede a fala, que segue com a sessão padrão.
 */
export async function activateVoiceAudio(): Promise<void> {
  try {
    await native?.activate();
  } catch {}
}

/** Depois da fala: devolve o volume da música e retoma o podcast pausado. */
export async function deactivateVoiceAudio(): Promise<void> {
  try {
    await native?.deactivate();
  } catch {}
}
