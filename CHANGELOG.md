# Changelog

Release notes start at 0.21.0. Dates come from the version commits. Each version links to its full commit history since the previous release.

## Unreleased

- `instantiateFaustModuleFromFile` gets Node's `fs` and `url` through `process.getBuiltinModule`, falling back to an `import()` that bundlers leave alone on Node older than 20.16: a browser build that imports `dist/esm` no longer warns that it externalized them, and needs no plugin to stub them out.

## [0.25.0](https://github.com/grame-cncm/faustwasm/compare/5c181bf...2e6cb54) (2026-12-13)

- Added `instantiateFaustModule(FaustModule, { wasm, data })` to the unbundled package, with `libfaust-wasm/libfaust-wasm.mjs`, the ES module form of `libfaust-wasm.js`: libfaust loads without a `blob:` import and without a bundler plugin. The bundled variants' `instantiateFaustModule` takes `{ wasm, data }` too.
- Added a `workletURL` option to `createNode` (mono and poly), in a new options-object form: the node runs in `dist/worklet/faust-processor.js`, one processor module for every program, added once per context, instead of a processor generated per program and loaded from a `blob:` URL. With both, a page needs no `blob:` in its Content Security Policy.
- Added a `workletURL` option to `createFFTNode`, in a new options-object form: the node runs in a module of the application that imports `dist/worklet/faust-fft-processor.js` and registers it with the application's FFT implementation (`registerFaustFFTProcessor(FFTUtils)`), instead of a module loaded from a `blob:` URL.
- Added an options-object form to `FaustDspGenerator.createFaustNode`, with `workletURL` and `compiler`: with both, the node it picks (mono or polyphonic) runs in the shared module, compiled by the caller's compiler instead of a libfaust imported from a `blob:` URL.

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
