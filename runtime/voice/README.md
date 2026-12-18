# Droy Voice readout

Android system speech (including installed TTS engines) and configured OpenAI-compatible endpoints remain available. External audio uses 24 kHz mono PCM16. Keys remain in the DSH credential provider. A retired local TTS selection requires an explicit provider confirmation; migration never plays audio. Protected or unverified sessions do not send text to system/network TTS.

The mobile app no longer ships local neural speech weights, local recognition, dictation, offline wake, or standard voice calls. Original audio and transcripts in existing messages remain available. Independent recording is separate from speech input.

See [third-party notices](THIRD_PARTY.md) for the pinned native runtime retained for embeddings.
