/**
 * The processors the shared worklet modules register
 * (`src/worklet/sharedProcessor.ts`, built to `dist/worklet/faust-processor.js`,
 * and `src/worklet/sharedFFTProcessor.ts`, built to
 * `dist/worklet/faust-fft-processor.js`).
 *
 * One name per kind of node, whatever the program, so that a module is added
 * once per context and serves every program. Shared by the modules, which
 * register them, and by the main thread, which creates nodes of them.
 */
export const kSharedMonoProcessor = 'faustwasm-mono';
export const kSharedPolyProcessor = 'faustwasm-poly';
/** The default name of `registerFaustFFTProcessor`, which takes another */
export const kSharedFFTProcessor = 'faustwasm-fft';
