/**
 * Entry point of the shared FFT AudioWorkletProcessor module.
 *
 * The FFT processor runs the caller's FFT implementation, the `FFTUtils` class.
 * Without `workletURL`, `createFFTNode` sends that class as its source text
 * (`toString()`), together with the program's `faustData`, in a module loaded
 * from a `blob:` URL. A module at a fixed URL cannot take code that way: a
 * class does not go through `processorOptions`, and evaluating its text would
 * need `'unsafe-eval'`.
 *
 * So this module, bundled by `build-worklets.js` into the ES module
 * `dist/worklet/faust-fft-processor.js`, registers nothing by itself. It
 * exports `registerFaustFFTProcessor`, which a module of the application calls
 * with its `FFTUtils`:
 *
 * ```js
 * // fft-worklet.js, served by the application: its URL is `workletURL`
 * import { registerFaustFFTProcessor } from './faust-fft-processor.js';
 * import FFTUtils from './fft-utils.js';
 * registerFaustFFTProcessor(FFTUtils);
 * ```
 *
 * The processor it registers serves every program, as the shared mono and poly
 * processors do (`sharedProcessor.ts`): each node brings its program in its
 * `processorOptions`, and the program's controls, unknown at registration, are
 * not AudioParams but messages. The four FFT AudioParams (`fftSize`,
 * `fftOverlap`, `windowFunction`, `noIFFT`) do not depend on the program and
 * stay; a node gives them its own starting values as `parameterData`.
 */
import getFaustFFTAudioWorkletProcessor from '../FaustFFTAudioWorkletProcessor';
import { FaustAudioWorkletProcessorCommunicator } from '../FaustAudioWorkletCommunicator';
import FaustWasmInstantiator from '../FaustWasmInstantiator';
import {
    FaustBaseWebAudioDsp,
    FaustMonoWebAudioDsp
} from '../FaustWebAudioDsp';
import type { FaustDspMeta, FFTUtils as FFTUtilsClass } from '../types';
import { kSharedFFTProcessor } from './sharedProcessorNames';

/** No program yet, so no control of its own to declare as an AudioParam. */
const noControls = { ui: [] } as unknown as FaustDspMeta;

/**
 * Register the FFT processor of `createFFTNode`'s `workletURL`, with an FFT
 * implementation, in the AudioWorkletGlobalScope this module runs in.
 *
 * @param FFTUtils the FFT implementation, as `createFFTNode` takes it
 * @param processorName the name to register; give the same one to
 * `createFFTNode` as `processorName` when it is not the default
 */
export const registerFaustFFTProcessor = (
    FFTUtils: typeof FFTUtilsClass,
    processorName = kSharedFFTProcessor
): void => {
    getFaustFFTAudioWorkletProcessor(
        {
            FaustBaseWebAudioDsp,
            FaustMonoWebAudioDsp,
            FaustWasmInstantiator,
            FaustAudioWorkletProcessorCommunicator,
            FFTUtils
        },
        { processorName, dspName: processorName, dspMeta: noControls }
    );
};
