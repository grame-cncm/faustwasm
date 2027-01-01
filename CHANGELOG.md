# Changelog

Release notes start at 0.21.0. Dates come from the version commits. Each version links to its full commit history since the previous release.

## 0.25.6 (2027-01-01)

- `[midi:pitchwheel <channel>]` drives its control from the pitch wheel of that channel (1 to 16, or 0 for all of them), and `[midi:pitchbend]`, with or without a channel, is read as `[midi:pitchwheel]`, as the C++ `MidiUI` does. Only `[midi:pitchwheel]` alone worked: the other forms were ignored, so a program that already contains one now responds to the pitch wheel.
- `[midi:ctrl]`, `[midi:key]`, `[midi:keyon]`, `[midi:keyoff]` and `[midi:pitchwheel]` are read with the spacing the C++ `MidiUI` accepts: any, or none, before the number, and what follows the last number is ignored. With two spaces before its channel, `[midi:ctrl 7  2]` followed every channel. A number above 127, such as `[midi:ctrl 200]`, has no effect, where it kept the DSP from being created.

## [0.25.5](https://github.com/grame-cncm/faustwasm/compare/b7d8dc4...b8e472f) (2027-01-01)

- WAV files with an extensible header (`WAVE_FORMAT_EXTENSIBLE`) are read, when they hold PCM or float samples: this is what ffmpeg writes for 24-bit, 32-bit integer and multichannel audio. The decoder, used by `faust2sndfile -in` and by the soundfile loader, rejected them with "Unsupported format in WAV file: 0xfffe".

## [0.25.4](https://github.com/grame-cncm/faustwasm/compare/b4906b8...b7d8dc4) (2027-01-01)

- An input that ends partway through a block is followed by silence in `FaustOfflineProcessor.render` without options, and so in `faust2sndfile -in`: the rest of that block repeated samples of the previous one. `compute` of the mono and polyphonic DSPs fills the rest of its buffer with zeros when an input array is shorter than it.

## [0.25.3](https://github.com/grame-cncm/faustwasm/compare/09e761e...b4906b8) (2026-12-29)

- WAV files with an odd-sized chunk are read and written as RIFF requires, with a pad byte after the chunk. The decoder, used by `faust2sndfile -in` and by the soundfile loader, failed with a `RangeError` when such a chunk came before the audio data; the encoder now adds the byte after 8-bit or 24-bit data of odd size, without changing the frame count. A file that omits the pad byte before its audio data, which RIFF does not allow, is no longer read.

## [0.25.2](https://github.com/grame-cncm/faustwasm/compare/8a564fc...09e761e) (2026-12-28)

- A relative path in `declare soundfiles`, such as `./local`, is resolved against the URL of the page. A base URL that cannot be used no longer keeps the soundfiles from loading: it is skipped, and each remaining URL is tried once.

## [0.25.1](https://github.com/grame-cncm/faustwasm/compare/2e6cb54...8a564fc) (2026-12-13)

- `instantiateFaustModuleFromFile` gets Node's `fs` and `url` through `process.getBuiltinModule`, falling back to an `import()` that bundlers leave alone on Node older than 20.16: a browser build that imports `dist/esm` no longer warns that it externalized them, and needs no plugin to stub them out.
- The npm package now includes this changelog.

## [0.25.0](https://github.com/grame-cncm/faustwasm/compare/5c181bf...2e6cb54) (2026-12-13)

- Added `instantiateFaustModule(FaustModule, { wasm, data })` to the unbundled package, with `libfaust-wasm/libfaust-wasm.mjs`, the ES module form of `libfaust-wasm.js`: libfaust loads without a `blob:` import and without a bundler plugin. The bundled variants' `instantiateFaustModule` takes `{ wasm, data }` too.
- Added a `workletURL` option to `createNode` (mono and poly), in a new options-object form: the node runs in `dist/worklet/faust-processor.js`, one processor module for every program, added once per context, instead of a processor generated per program and loaded from a `blob:` URL. With both, a page needs no `blob:` in its Content Security Policy.
- Added a `workletURL` option to `createFFTNode`, in a new options-object form: the node runs in a module of the application that imports `dist/worklet/faust-fft-processor.js` and registers it with the application's FFT implementation (`registerFaustFFTProcessor(FFTUtils)`), instead of a module loaded from a `blob:` URL.
- Added an options-object form to `FaustDspGenerator.createFaustNode`, with `workletURL` and `compiler`: with both, the node it picks (mono or polyphonic) runs in the shared module, compiled by the caller's compiler instead of a libfaust imported from a `blob:` URL.

## [0.24.1](https://github.com/grame-cncm/faustwasm/compare/14d68da...5c181bf) (2026-12-12)

- Offline renders end on their last frame: `FaustOfflineProcessor` computes only the frames asked for, so the state and the bargraphs after a render are those of its last frame, and consecutive renders continue each other exactly. `compute` of the mono and polyphonic DSPs takes the number of frames to render, the buffer size by default.
- Fixed "memory access out of bounds" with large buffer sizes, such as 16384 frames.
- `AudioData.audioBuffer` takes `Float64Array` channels, copied unrounded into a `-double` program.
- The soundfile loader and the voice allocator print their diagnostics only when `FaustBaseWebAudioDsp.gDebug` is set.

## [0.24.0](https://github.com/grame-cncm/faustwasm/compare/f9e6865...14d68da) (2026-12-12)

- Updated faust-ui to 1.3.0: a `[color:r g b]` metadata colors a widget, or a group's panel and its widgets, in standalone pages and PWAs.
- `FaustOfflineProcessor.render(inputs, length, { events, onBlock })` lands each event on its exact frame (a parameter write, or a closure such as a `keyOn`), calls `onBlock` after each block, and returns `Float64Array` frames for a `-double` program.
- Fixed voice stealing for polyphonic DSPs with inputs: the incoming note of a stolen voice read the inputs from the start of the block instead of its second half.

## [0.23.3](https://github.com/grame-cncm/faustwasm/compare/3c05931...f9e6865) (2026-12-08)

- Generated standalone pages and PWAs start audio and sensors inside the user's gesture, which iOS requires to grant sound and the motion sensors. The iPhone's silent switch no longer mutes them, they resume after an interruption (a call, Siri, a locked screen), and they suspend audio, sensors and MIDI while hidden.
- The microphone opens only for a DSP with inputs, once, and an opening that failed is tried again on the next gesture.
- Notes held on the computer keyboard or on a MIDI input are released when the page is hidden.
- The service worker of a PWA fails to install when it cannot cache `faust-pwa.js`, instead of taking over a page it cannot start offline.
- The local playback of the remote control is no longer muted by the iPhone's silent switch.

## [0.23.2](https://github.com/grame-cncm/faustwasm/compare/e2cc1a3...3c05931) (2026-11-29)

- MIDI control mappings now drive buttons and checkboxes from 0 to 1.

## [0.23.1](https://github.com/grame-cncm/faustwasm/compare/311ae86...e2cc1a3) (2026-11-29)

- Updated the bundled Faust compiler to 2.95.5.
- Added benchmarks comparing native Faust, direct WebAssembly calls and the FaustWasm processing path.

## [0.23.0](https://github.com/grame-cncm/faustwasm/compare/6acbba1...311ae86) (2026-11-21)

- Updated the bundled Faust compiler to 2.95.0.
- Added remote control over WebRTC with a WebSocket relay fallback. The CLI can generate a host page and remote control PWA with `-remote`. Max/MSP examples show how phones can control patches.
- Fixed an intermittent hang in the Node.js file compilation tools.
- Fixed AudioWorklet parameter reads so `getParamValue` reflects changes made on the audio thread.

## [0.22.0](https://github.com/grame-cncm/faustwasm/compare/12deddd...6acbba1) (2026-11-18)

- Updated the bundled Faust compiler to 2.94.0.
- Added `FaustSvgDiagrams.display` for browsing diagrams and starting the player for steppable diagrams.

## [0.21.1](https://github.com/grame-cncm/faustwasm/compare/2a90815...12deddd) (2026-11-15)

- Fixed PWA service worker registration when the page had already loaded.

## [0.21.0](https://github.com/grame-cncm/faustwasm/compare/4403c77...2a90815) (2026-11-15)

- Made the level at which a released polyphonic voice is freed configurable.
