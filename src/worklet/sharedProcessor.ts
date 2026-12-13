/**
 * Entry point of the shared AudioWorkletProcessor module.
 *
 * The three other entry points are bundled into strings that `createNode`
 * completes with one program's `faustData` and loads from a `blob:` URL. This
 * one is bundled by `build-worklets.js` into a file of its own,
 * `dist/worklet/faust-processor.js`, which an application serves and passes to
 * `createNode` as `workletURL`: nothing is generated per program, so no
 * `blob:` URL is needed (a Content Security Policy can keep `blob:` out of
 * `script-src`), and `addModule` runs once per context.
 *
 * It registers one monophonic and one polyphonic processor, under fixed names,
 * that every program shares. A node brings its program in its
 * `processorOptions` -- the factory with its JSON and its compiled
 * `WebAssembly.Module`, the mixer and effect of a polyphonic one -- exactly as
 * for the generated processors, which already read them from there.
 *
 * What a processor cannot get from its options is what it declares when it is
 * registered: its AudioParams, which the generated processors derive from the
 * program's JSON. The program is not known when this module loads, so these
 * processors declare none. The node then has no `parameters`, and writes every
 * control by message, which the processor applies on the frame of its `time`.
 */
import getFaustAudioWorkletProcessor from '../FaustAudioWorkletProcessor';
import { FaustAudioWorkletProcessorCommunicator } from '../FaustAudioWorkletCommunicator';
import FaustWasmInstantiator from '../FaustWasmInstantiator';
import {
    FaustBaseWebAudioDsp,
    FaustMonoWebAudioDsp,
    FaustPolyWebAudioDsp,
    FaustWebAudioDspVoice
} from '../FaustWebAudioDsp';
import type { FaustDspMeta } from '../types';
import {
    kSharedMonoProcessor,
    kSharedPolyProcessor
} from './sharedProcessorNames';

/** No program yet, so no control to declare as an AudioParam. */
const noControls = { ui: [] } as unknown as FaustDspMeta;

getFaustAudioWorkletProcessor<false>(
    {
        FaustBaseWebAudioDsp,
        FaustMonoWebAudioDsp,
        FaustWasmInstantiator,
        FaustAudioWorkletProcessorCommunicator,
        FaustPolyWebAudioDsp: undefined,
        FaustWebAudioDspVoice: undefined
    },
    {
        processorName: kSharedMonoProcessor,
        dspName: kSharedMonoProcessor,
        dspMeta: noControls,
        poly: false
    }
);

getFaustAudioWorkletProcessor<true>(
    {
        FaustBaseWebAudioDsp,
        FaustMonoWebAudioDsp: undefined,
        FaustPolyWebAudioDsp,
        FaustWebAudioDspVoice,
        FaustWasmInstantiator,
        FaustAudioWorkletProcessorCommunicator
    },
    {
        processorName: kSharedPolyProcessor,
        dspName: kSharedPolyProcessor,
        dspMeta: noControls,
        poly: true
    }
);
