/**
 * The sound of a kit's editor (`@kition/kit-editor/sound`): a player for what the engine renders piece
 * by piece, and the microphone. It needs neither React nor a document, so a kit's unit tests load it.
 */
export { SoundPlayer, type HeardChunk, type SoundContext, type SoundFailure, type SoundPlayerOptions } from './player.ts'
export { wholeSound, type SoundSource } from './source.ts'
export { Microphone, MicrophoneError, microphoneFailure, type MicrophoneDevice, type MicrophoneOptions, type MicrophoneProblem, type MicrophoneTake } from './microphone.ts'
