import {
    ComputeHandler,
    FaustBaseWebAudioDsp,
    FaustTimedEvent,
    FaustMonoWebAudioDsp,
    FaustPolyWebAudioDsp,
    IFaustBaseWebAudioDsp,
    IFaustMonoWebAudioDsp,
    IFaustPolyWebAudioDsp,
    InputParamHandler,
    MetadataHandler,
    OutputParamHandler,
    PlotHandler,
    NonFiniteHandler
} from './FaustWebAudioDsp';
import { AudioParamDescriptor, FaustUIItem } from './types';

/**
 * A change due at a frame of an offline render, counted from the start of
 * the `render` call.
 *
 * Either a closure, as in `FaustTimedEvent` (a `keyOn`, a MIDI message, any
 * write the caller knows how to perform), or a parameter write by path.
 */
export type FaustOfflineEvent =
    FaustTimedEvent | { frame: number; path: string; value: number };

/** One block of an offline render, handed to `onBlock` once it is computed. */
export interface FaustOfflineBlock {
    /** The block's first frame, counted from the start of the `render` call */
    start: number;
    /** Its number of frames: the buffer size, or less for the last block */
    frames: number;
    /** Views of the block in the arrays `render` returns, one per output */
    outputs: Float32Array[] | Float64Array[];
}

/** The options of a timed offline render. */
export interface FaustOfflineRenderOptions {
    /**
     * Changes applied on their exact frame: the block that holds one is
     * rendered in slices around it, as `compute` does with `FaustTimedEvent`.
     * Any order; events on one frame keep their order. A frame before 0 is
     * applied at 0, one at or past the end after the last block, so that no
     * event is dropped.
     */
    events?: FaustOfflineEvent[];
    /**
     * Called after each block: bargraphs read there with `getParamValue`
     * hold their value at the end of that block.
     */
    onBlock?: (block: FaustOfflineBlock) => void;
}

/**
 *  For offline rendering.
 */
export interface IFaustOfflineProcessor extends IFaustBaseWebAudioDsp {
    render(
        inputs?: Float32Array[],
        length?: number,
        onUpdate?: (sample: number) => void
    ): Float32Array[];
    render(
        inputs: (Float32Array | Float64Array)[] | undefined,
        length: number | undefined,
        options: FaustOfflineRenderOptions
    ): Float32Array[] | Float64Array[];
}

export interface IFaustMonoOfflineProcessor
    extends IFaustOfflineProcessor, IFaustMonoWebAudioDsp {}
export interface IFaustPolyOfflineProcessor
    extends IFaustOfflineProcessor, IFaustPolyWebAudioDsp {}

export class FaustOfflineProcessor<Poly extends boolean = false> {
    protected fDSPCode!: Poly extends true
        ? FaustPolyWebAudioDsp
        : FaustMonoWebAudioDsp;

    protected fBufferSize: number;
    protected fInputs: Float32Array[];
    protected fOutputs: Float32Array[];

    constructor(
        instance: Poly extends true
            ? FaustPolyWebAudioDsp
            : FaustMonoWebAudioDsp,
        bufferSize: number
    ) {
        this.fDSPCode = instance;
        this.fBufferSize = bufferSize;
        this.fInputs = new Array(this.fDSPCode.getNumInputs())
            .fill(null)
            .map(() => new Float32Array(bufferSize));
        this.fOutputs = new Array(this.fDSPCode.getNumOutputs())
            .fill(null)
            .map(() => new Float32Array(bufferSize));
    }

    // Public API

    getParameterDescriptors() {
        const params = [] as AudioParamDescriptor[];
        // Analyse voice JSON to generate AudioParam parameters
        const callback = (item: FaustUIItem) => {
            let param: AudioParamDescriptor | null = null;
            const polyKeywords = [
                '/gate',
                '/freq',
                '/gain',
                '/key',
                '/vel',
                '/velocity'
            ];
            const isPolyReserved =
                'address' in item &&
                !!polyKeywords.find((k) => item.address.endsWith(k));
            if (
                this.fDSPCode instanceof FaustMonoWebAudioDsp ||
                !isPolyReserved
            ) {
                if (
                    item.type === 'vslider' ||
                    item.type === 'hslider' ||
                    item.type === 'nentry'
                ) {
                    param = {
                        name: item.address,
                        defaultValue: item.init || 0,
                        minValue: item.min || 0,
                        maxValue: item.max || 0
                    };
                } else if (item.type === 'button' || item.type === 'checkbox') {
                    param = {
                        name: item.address,
                        defaultValue: item.init || 0,
                        minValue: 0,
                        maxValue: 1
                    };
                }
            }
            if (param) params.push(param);
        };
        FaustBaseWebAudioDsp.parseUI(this.fDSPCode.getUI(), callback);
        return params;
    }
    compute(input: Float32Array[], output: Float32Array[]) {
        return this.fDSPCode.compute(input, output);
    }

    setOutputParamHandler(handler: OutputParamHandler) {
        this.fDSPCode.setOutputParamHandler(handler);
    }
    getOutputParamHandler() {
        return this.fDSPCode.getOutputParamHandler();
    }
    callOutputParamHandler(path: string, value: number) {
        this.fDSPCode.callOutputParamHandler(path, value);
    }

    setInputParamHandler(handler: InputParamHandler) {
        this.fDSPCode.setInputParamHandler(handler);
    }
    getInputParamHandler() {
        return this.fDSPCode.getInputParamHandler();
    }
    callInputParamHandler(path: string, value: number) {
        this.fDSPCode.callInputParamHandler(path, value);
    }

    setComputeHandler(handler: ComputeHandler) {
        this.fDSPCode.setComputeHandler(handler);
    }
    getComputeHandler() {
        return this.fDSPCode.getComputeHandler();
    }

    setPlotHandler(handler: PlotHandler) {
        this.fDSPCode.setPlotHandler(handler);
    }
    getPlotHandler() {
        return this.fDSPCode.getPlotHandler();
    }

    setNonFiniteHandler(handler: NonFiniteHandler | null) {
        this.fDSPCode.setNonFiniteHandler(handler);
    }
    getNonFiniteHandler() {
        return this.fDSPCode.getNonFiniteHandler();
    }

    getNumInputs() {
        return this.fDSPCode.getNumInputs();
    }
    getNumOutputs() {
        return this.fDSPCode.getNumOutputs();
    }

    metadata(handler: MetadataHandler) {}

    midiMessage(data: number[] | Uint8Array) {
        this.fDSPCode.midiMessage(data);
    }

    setMidiChannel(channel: number) {
        this.fDSPCode.setMidiChannel(channel);
    }
    getMidiChannel() {
        return this.fDSPCode.getMidiChannel();
    }

    ctrlChange(chan: number, ctrl: number, value: number) {
        this.fDSPCode.ctrlChange(chan, ctrl, value);
    }
    pitchWheel(chan: number, value: number) {
        this.fDSPCode.pitchWheel(chan, value);
    }
    keyOn(channel: number, pitch: number, velocity: number) {
        this.fDSPCode.keyOn(channel, pitch, velocity);
    }
    keyOff(channel: number, pitch: number, velocity: number) {
        this.fDSPCode.keyOff(channel, pitch, velocity);
    }

    setParamValue(path: string, value: number) {
        this.fDSPCode.setParamValue(path, value);
    }
    getParamValue(path: string) {
        return this.fDSPCode.getParamValue(path);
    }
    getParams() {
        return this.fDSPCode.getParams();
    }

    getMeta() {
        return this.fDSPCode.getMeta();
    }
    getJSON() {
        return this.fDSPCode.getJSON();
    }
    getDescriptors() {
        return this.fDSPCode.getDescriptors();
    }
    getUI() {
        return this.fDSPCode.getUI();
    }

    init() {
        this.fDSPCode.init();
    }

    instanceInit() {
        this.fDSPCode.instanceInit();
    }

    instanceClear() {
        this.fDSPCode.instanceClear();
    }

    instanceConstants() {
        this.fDSPCode.instanceConstants();
    }

    instanceResetUserInterface() {
        this.fDSPCode.instanceResetUserInterface();
    }

    start() {
        this.fDSPCode.start();
    }
    stop() {
        this.fDSPCode.stop();
    }

    destroy() {
        this.fDSPCode.destroy();
    }

    get hasAccInput() {
        return this.fDSPCode.hasAccInput;
    }

    propagateAcc(
        accelerationIncludingGravity: NonNullable<
            DeviceMotionEvent['accelerationIncludingGravity']
        >,
        invert: boolean = false
    ) {
        this.fDSPCode.propagateAcc(accelerationIncludingGravity, invert);
    }

    get hasGyrInput() {
        return this.fDSPCode.hasGyrInput;
    }

    propagateGyr(
        event: Pick<DeviceOrientationEvent, 'alpha' | 'beta' | 'gamma'>
    ) {
        this.fDSPCode.propagateGyr(event);
    }

    startSensors(): void {}

    stopSensors(): void {}

    /**
     * Render frames in an array.
     *
     * With a callback (or nothing) as third argument, the frames come back as
     * `Float32Array`s, whatever the precision of the DSP.
     *
     * With an options object, the render is timed: the `events` land on their
     * exact frame, `onBlock` is called after each block, and the frames come
     * back in the precision of the DSP, `Float64Array`s for a DSP compiled
     * with `-double`. The inputs may then be `Float64Array`s too.
     *
     * The DSP keeps its state from one render to the next. Each block
     * computes a whole buffer, so a `length` that is a multiple of the buffer
     * size makes successive renders continue each other exactly.
     *
     * @param inputs - input signal, one array per input; a missing or short one is followed by silence
     * @param length - the number of frames to render (default: bufferSize)
     * @param onUpdate - a callback after each buffer calculated, with an argument "current sample", or the options of a timed render
     * @return an array with the rendered frames, one per output
     */
    render(
        inputs?: Float32Array[],
        length?: number,
        onUpdate?: (sample: number) => void
    ): Float32Array[];
    render(
        inputs: (Float32Array | Float64Array)[] | undefined,
        length: number | undefined,
        options: FaustOfflineRenderOptions
    ): Float32Array[] | Float64Array[];
    render(
        inputs: (Float32Array | Float64Array)[] = [],
        length = this.fBufferSize,
        onUpdate?: ((sample: number) => void) | FaustOfflineRenderOptions
    ): Float32Array[] | Float64Array[] {
        if (onUpdate !== null && typeof onUpdate === 'object') {
            return this.renderTimed(inputs ?? [], length, onUpdate);
        }
        return this.renderFloat(
            (inputs ?? []) as Float32Array[],
            length,
            onUpdate
        );
    }

    /** Whether the DSP computes in double: its frames are then `Float64Array`s. */
    get isDouble(): boolean {
        const options = this.fDSPCode.getMeta()?.compile_options ?? '';
        return /(^|\s)-double(\s|$)/.test(options);
    }

    /**
     * The timed render: blocks of the buffer size, each cut at its events,
     * in the precision of the DSP.
     */
    protected renderTimed(
        inputs: (Float32Array | Float64Array)[],
        length: number,
        options: FaustOfflineRenderOptions
    ): Float32Array[] | Float64Array[] {
        if (!Number.isInteger(length) || length < 0)
            throw new RangeError(
                `render: length must be a whole number of frames, not ${length}`
            );
        const Sample = this.isDouble ? Float64Array : Float32Array;
        const numInputs = this.fDSPCode.getNumInputs();
        const numOutputs = this.fDSPCode.getNumOutputs();
        const size = this.fBufferSize;
        const outputs = Array.from(
            { length: numOutputs },
            () => new Sample(length)
        );
        const blockIn = Array.from(
            { length: numInputs },
            () => new Sample(size)
        );
        const blockOut = Array.from(
            { length: numOutputs },
            () => new Sample(size)
        );
        const events = this.timedEvents(options.events ?? [], length);
        let next = 0;
        // The node has to be started before rendering
        this.fDSPCode.start();
        try {
            for (let l = 0; l < length; l += size) {
                const frames = Math.min(length - l, size);
                for (let i = 0; i < numInputs; i++) {
                    const block = blockIn[i];
                    const input = inputs[i];
                    const end = input ? Math.min(input.length, l + size) : l;
                    if (end > l) {
                        block.set(input.subarray(l, end));
                        block.fill(0, end - l);
                    } else {
                        block.fill(0);
                    }
                }
                const due: FaustTimedEvent[] = [];
                while (
                    next < events.length &&
                    events[next].frame < l + frames
                ) {
                    const event = events[next++];
                    due.push({ frame: event.frame - l, apply: event.apply });
                }
                // compute copies with `set`, which converts between the two
                // widths: buffers of the DSP's own precision lose nothing
                // the last block renders its frames only: the render ends on
                // its last frame, and so do the state and the bargraphs
                this.fDSPCode.compute(
                    blockIn as Float32Array[],
                    blockOut as Float32Array[],
                    due.length ? due : undefined,
                    frames
                );
                for (let i = 0; i < numOutputs; i++) {
                    outputs[i].set(blockOut[i].subarray(0, frames), l);
                }
                options.onBlock?.({
                    start: l,
                    frames,
                    outputs: outputs.map((o) => o.subarray(l, l + frames)) as
                        Float32Array[] | Float64Array[]
                });
            }
        } finally {
            // Applied, not dropped: the events at or past the end
            while (next < events.length) events[next++].apply();
            // The node can be stopped after rendering
            this.fDSPCode.stop();
        }
        return outputs as Float32Array[] | Float64Array[];
    }

    /** The events as closures on whole frames within `[0, length]`, in time order. */
    protected timedEvents(events: FaustOfflineEvent[], length: number) {
        return events
            .map((event, order) => {
                if (!Number.isFinite(event.frame))
                    throw new RangeError(
                        `render: an event frame must be a finite number, not ${event.frame}`
                    );
                const frame = Math.min(
                    Math.max(Math.round(event.frame), 0),
                    length
                );
                const apply =
                    'apply' in event
                        ? event.apply
                        : () => this.setParamValue(event.path, event.value);
                return { frame, order, apply };
            })
            .sort((a, b) => a.frame - b.frame || a.order - b.order);
    }

    /** The render of Float32Array frames, unchanged from earlier versions. */
    protected renderFloat(
        inputs: Float32Array[],
        length: number,
        onUpdate?: (sample: number) => void
    ): Float32Array[] {
        let l = 0;
        const outputs = new Array(this.fDSPCode.getNumOutputs())
            .fill(null)
            .map(() => new Float32Array(length));
        // The node has to be started before rendering
        this.fDSPCode.start();
        while (l < length) {
            const sliceLength = Math.min(length - l, this.fBufferSize);
            for (let i = 0; i < this.fDSPCode.getNumInputs(); i++) {
                let input: Float32Array;
                if (inputs[i]) {
                    if (inputs[i].length <= l) {
                        input = new Float32Array(sliceLength);
                    } else if (inputs[i].length > l + sliceLength) {
                        input = inputs[i].subarray(l, l + sliceLength);
                    } else {
                        input = inputs[i].subarray(l, inputs[i].length);
                    }
                } else {
                    input = new Float32Array(sliceLength);
                }
                this.fInputs[i] = input;
            }
            this.fDSPCode.compute(this.fInputs, this.fOutputs);
            for (let i = 0; i < this.fDSPCode.getNumOutputs(); i++) {
                const output = this.fOutputs[i];
                if (sliceLength < this.fBufferSize) {
                    outputs[i].set(output.subarray(0, sliceLength), l);
                } else {
                    outputs[i].set(output, l);
                }
            }
            l += sliceLength;
            onUpdate?.(l);
        }
        // The node can be stopped after rendering
        this.fDSPCode.stop();
        return outputs;
    }
}

export class FaustMonoOfflineProcessor
    extends FaustOfflineProcessor<false>
    implements IFaustMonoWebAudioDsp {}

export class FaustPolyOfflineProcessor
    extends FaustOfflineProcessor<true>
    implements IFaustPolyWebAudioDsp
{
    keyOn(channel: number, pitch: number, velocity: number) {
        this.fDSPCode.keyOn(channel, pitch, velocity);
    }
    keyOff(channel: number, pitch: number, velocity: number) {
        this.fDSPCode.keyOff(channel, pitch, velocity);
    }
    allNotesOff(hard: boolean) {
        this.fDSPCode.allNotesOff(hard);
    }
    // The DSP renders on this thread: the count is always current
    getNumActiveVoices() {
        return this.fDSPCode.getNumActiveVoices();
    }
}

export default FaustOfflineProcessor;
