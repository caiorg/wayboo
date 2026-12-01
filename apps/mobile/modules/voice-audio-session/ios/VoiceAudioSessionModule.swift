import ExpoModulesCore

public final class VoiceAudioSessionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("VoiceAudioSession")

    AsyncFunction("activate") {
      try VoiceSession.activate()
    }

    AsyncFunction("deactivate") {
      try VoiceSession.deactivate()
    }
  }
}
