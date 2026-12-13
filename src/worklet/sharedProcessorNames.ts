/**
 * The processors the shared worklet module registers
 * (`src/worklet/sharedProcessor.ts`, built to `dist/worklet/faust-processor.js`).
 *
 * One name per kind of node, whatever the program, so that the module is added
 * once per context and serves every program. Shared by the module, which
 * registers them, and by the main thread, which creates nodes of them.
 */
export const kSharedMonoProcessor = 'faustwasm-mono';
export const kSharedPolyProcessor = 'faustwasm-poly';
