import AVFoundation

/// Sessão de áudio da voz da navegação. O `expo-speech` não configura a `AVAudioSession`, e a categoria padrão
/// (`soloAmbient`) silencia com a tela bloqueada e na chave de silêncio. Com `playback`, a fala continua com a tela
/// bloqueada (`UIBackgroundModes` `audio`). `voicePrompt` é o modo para texto falado. `duckOthers` abaixa a música
/// durante a fala e `interruptSpokenAudioAndMixWithOthers` pausa podcasts e audiolivros.
enum VoiceSession {
  static func activate(_ session: AVAudioSession = .sharedInstance()) throws {
    try session.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
    try session.setActive(true)
  }

  /// Ao fim da fala: a música volta ao volume normal e o podcast pausado é avisado para retomar.
  static func deactivate(_ session: AVAudioSession = .sharedInstance()) throws {
    try session.setActive(false, options: .notifyOthersOnDeactivation)
  }
}
