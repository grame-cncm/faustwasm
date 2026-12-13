import {
    InputParamHandler,
    OutputParamHandler,
    ComputeHandler,
    PlotHandler,
    NonFiniteHandler,
    UIHandler,
    MetadataHandler,
    FaustBaseWebAudioDsp,
    IFaustMonoWebAudioDsp,
    IFaustPolyWebAudioDsp
} from './FaustWebAudioDsp';
import type { FaustAudioWorkletNodeOptions } from './FaustAudioWorkletProcessor';
import type {
    LooseFaustDspFactory,
    FaustDspMeta,
    FaustUIInputItem,
    FaustUIItem
} from './types';
import { FaustAudioWorkletNodeCommunicator } from './FaustAudioWorkletCommunicator';
import {
    kSharedMonoProcessor,
    kSharedPolyProcessor
} from './worklet/sharedProcessorNames';

/**
 * Base class for Monophonic and Polyphonic AudioWorkletNode
 */
export class FaustAudioWorkletNode<
    Poly extends boolean = false
> extends (globalThis.AudioWorkletNode || null) {
    protected fJSONDsp: FaustDspMeta;
    protected fJSON: string;
    /** Received MIDI channel, as last sent to the processor. */
    protected fMidiChannel = 0;
    protected fInputsItems: string[];
    protected fOutputHandler: OutputParamHandler | null;
    protected fInputHandler: InputParamHandler | null;
    protected fComputeHandler: ComputeHandler | null;
    protected fPlotHandler: PlotHandler | null;
    protected fNonFiniteHandler: NonFiniteHandler | null;
    protected fUICallback: UIHandler;
    protected fDescriptor: FaustUIInputItem[];
    protected fCommunicator: FaustAudioWorkletNodeCommunicator;
    protected fParamAliases: Record<string, string>;
    /**
     * Values the DSP was given on the audio thread -- by a sensor mapping or
     * a MIDI controller -- after the node last wrote the same parameter.
     * Those writes do not touch the `AudioParam`, so `getParamValue` answers
     * from here first. A write of the node clears its entry.
     *
     * Last write wins in the order the node learns of them: a sensor write
     * the processor applied just before a `setParamValue` it had not yet
     * received, but reported after that call, is taken as the newer one
     * until the next write of either.
     */
    protected fAudioThreadValues: Record<string, number> = {};
    /**
     * The node's own writes, for a node of the shared processor module: its
     * processors declare no AudioParam (see `src/worklet/sharedProcessor.ts`),
     * so `getParamValue` answers from here what it otherwise reads from the
     * `AudioParam`, starting from each control's `init`. Null for a generated
     * processor.
     */
    protected fParamValues: Record<string, number> | null = null;
    #hasAccInput = false;
    #hasGyrInput = false;

    constructor(
        context: BaseAudioContext,
        name: string,
        factory: LooseFaustDspFactory,
        options: Partial<FaustAudioWorkletNodeOptions<Poly>> = {}
    ) {
        // Create JSON object
        const JSONObj: FaustDspMeta = JSON.parse(factory.json);

        // Create proxy FaustAudioWorkletProcessor
        super(context, name, {
            numberOfInputs: JSONObj.inputs > 0 ? 1 : 0,
            numberOfOutputs: JSONObj.outputs > 0 ? 1 : 0,
            channelCount: Math.max(1, JSONObj.inputs),
            outputChannelCount: [JSONObj.outputs],
            channelCountMode: 'explicit',
            channelInterpretation: 'speakers',
            processorOptions: options.processorOptions,
            ...options
        });

        this.fJSONDsp = JSONObj;
        this.fJSON = factory.json;
        // The processor's DSP reads the same metadata
        this.fMidiChannel = FaustBaseWebAudioDsp.parseMidiChannel(
            this.fJSONDsp.meta
        );
        this.fOutputHandler = null;
        this.fInputHandler = null;
        this.fComputeHandler = null;
        this.fPlotHandler = null;
        this.fNonFiniteHandler = null;
        this.fDescriptor = [];
        this.fParamAliases = {};
        if (name === kSharedMonoProcessor || name === kSharedPolyProcessor)
            this.fParamValues = {};

        // Parse UI
        this.fInputsItems = [];
        this.fUICallback = (item: FaustUIItem) => {
            if (
                item.type === 'vslider' ||
                item.type === 'hslider' ||
                item.type === 'button' ||
                item.type === 'checkbox' ||
                item.type === 'nentry'
            ) {
                // Keep inputs adresses
                this.fInputsItems.push(item.address);
                this.fDescriptor.push(item);
                if (this.fParamValues)
                    this.fParamValues[item.address] = item.init || 0;
                const registerAlias = (alias: string) => {
                    if (!this.fParamAliases[alias]) {
                        this.fParamAliases[alias] = item.address;
                    }
                };
                registerAlias(item.shortname);
                registerAlias(item.label);
                if (!item.meta) return;
                item.meta.forEach((meta) => {
                    const { acc, gyr } = meta;
                    if (acc) this.#hasAccInput = true;
                    if (gyr) this.#hasGyrInput = true;
                });
            }
        };

        FaustBaseWebAudioDsp.parseUI(this.fJSONDsp.ui, this.fUICallback);

        this.fCommunicator = new FaustAudioWorkletNodeCommunicator(this.port);

        // Patch it with additional functions
        this.port.addEventListener('message', this.handleMessageAux);
        this.port.start();
    }

    protected handleMessageAux = (e: MessageEvent) => {
        if (e.data.type === 'out-param' && this.fOutputHandler) {
            this.fOutputHandler(e.data.path, e.data.value);
        } else if (e.data.type === 'in-param') {
            if (e.data.fromNode === false)
                this.fAudioThreadValues[e.data.path] = e.data.value;
            this.fInputHandler?.(e.data.path, e.data.value);
        } else if (e.data.type === 'plot' && this.fPlotHandler) {
            this.fPlotHandler(e.data.value, e.data.index, e.data.events);
        } else if (e.data.type === 'nonfinite' && this.fNonFiniteHandler) {
            this.fNonFiniteHandler();
        }
    };

    // Accelerometer and gyroscope handlers
    private handleDeviceMotion = ({
        accelerationIncludingGravity
    }: DeviceMotionEvent) => {
        const isAndroid: boolean = /Android/i.test(navigator.userAgent);
        if (!accelerationIncludingGravity) return;
        const { x, y, z } = accelerationIncludingGravity;
        this.propagateAcc({ x, y, z }, isAndroid);
    };

    private handleDeviceOrientation = ({
        alpha,
        beta,
        gamma
    }: DeviceOrientationEvent) => {
        this.propagateGyr({ alpha, beta, gamma });
    };

    // Public API

    /** Setup accelerometer and gyroscope handlers */
    async startSensors() {
        if (this.hasAccInput) {
            if (window.DeviceMotionEvent) {
                // iOS 13+ requires a user gesture to enable DeviceMotionEvent, to be done in the main thread
                window.addEventListener(
                    'devicemotion',
                    this.handleDeviceMotion,
                    true
                );
            } else {
                // Browser doesn't support DeviceMotionEvent
                console.log('Cannot set the accelerometer handler.');
            }
        }
        if (this.hasGyrInput) {
            if (window.DeviceMotionEvent) {
                // iOS 13+ requires a user gesture to enable DeviceMotionEvent, to be done in the main thread
                window.addEventListener(
                    'deviceorientation',
                    this.handleDeviceOrientation,
                    true
                );
            } else {
                // Browser doesn't support DeviceMotionEvent
                console.log('Cannot set the gyroscope handler.');
            }
        }
    }

    stopSensors() {
        if (this.hasAccInput) {
            window.removeEventListener(
                'devicemotion',
                this.handleDeviceMotion,
                true
            );
        }
        if (this.hasGyrInput) {
            window.removeEventListener(
                'deviceorientation',
                this.handleDeviceOrientation,
                true
            );
        }
    }

    setOutputParamHandler(handler: OutputParamHandler | null) {
        this.fOutputHandler = handler;
    }
    getOutputParamHandler() {
        return this.fOutputHandler;
    }
    callOutputParamHandler(path: string, value: number) {
        if (this.fOutputHandler) {
            this.fOutputHandler(path, value);
        }
    }

    setInputParamHandler(handler: InputParamHandler | null) {
        this.fInputHandler = handler;
    }
    getInputParamHandler() {
        return this.fInputHandler;
    }
    callInputParamHandler(path: string, value: number) {
        if (this.fInputHandler) {
            this.fInputHandler(path, value);
        }
    }

    setComputeHandler(handler: ComputeHandler | null) {
        this.fComputeHandler = handler;
    }
    getComputeHandler(): ComputeHandler | null {
        return this.fComputeHandler;
    }

    setPlotHandler(handler: PlotHandler | null) {
        this.fPlotHandler = handler;
        // Set PlotHandler on processor side
        if (this.fPlotHandler) {
            this.port.postMessage({ type: 'setPlotHandler', data: true });
        } else {
            this.port.postMessage({ type: 'setPlotHandler', data: false });
        }
    }
    getPlotHandler(): PlotHandler | null {
        return this.fPlotHandler;
    }

    setNonFiniteHandler(handler: NonFiniteHandler | null) {
        this.fNonFiniteHandler = handler;
        // Set the non-finite guard on processor side
        this.port.postMessage({
            type: 'setNonFiniteHandler',
            data: !!this.fNonFiniteHandler
        });
    }
    getNonFiniteHandler(): NonFiniteHandler | null {
        return this.fNonFiniteHandler;
    }

    setupWamEventHandler() {
        this.port.postMessage({ type: 'setupWamEventHandler' });
    }

    getNumInputs() {
        return this.fJSONDsp.inputs;
    }
    getNumOutputs() {
        return this.fJSONDsp.outputs;
    }

    // Implemented in subclasses
    compute(inputs: Float32Array[], outputs: Float32Array[]) {
        return false;
    }

    metadata(handler: MetadataHandler) {
        if (this.fJSONDsp.meta) {
            this.fJSONDsp.meta.forEach((meta) =>
                handler(Object.keys(meta)[0], meta[Object.keys(meta)[0]])
            );
        }
    }

    /**
     * `time` is in AudioContext seconds, the clock `AudioParam` methods take.
     *
     * With a time, the processor holds the message until the block containing
     * that instant and applies it on the exact sample. Without one, it is
     * applied on arrival.
     *
     * A time already in the past is late, not rejected: the message happens at
     * the top of the next block. `setParamValue` is the exception -- it also
     * writes an `AudioParam`, and `setValueAtTime` throws on a negative time.
     */
    midiMessage(data: number[] | Uint8Array, time?: number): void {
        // Sent as bytes: the processor's DSP applies the received channel
        // (see `setMidiChannel`) before decoding them
        this.port.postMessage({ type: 'midi', data: data, time });
    }

    setMidiChannel(channel: number) {
        this.fMidiChannel =
            Number.isInteger(channel) && channel >= 0 && channel <= 16
                ? channel
                : 0;
        this.port.postMessage({ type: 'midiChannel', data: this.fMidiChannel });
    }

    getMidiChannel() {
        return this.fMidiChannel;
    }

    ctrlChange(channel: number, ctrl: number, value: number, time?: number) {
        const e = { type: 'ctrlChange', data: [channel, ctrl, value], time };
        this.port.postMessage(e);
    }
    pitchWheel(channel: number, wheel: number, time?: number) {
        const e = { type: 'pitchWheel', data: [channel, wheel], time };
        this.port.postMessage(e);
    }
    keyOn(channel: number, pitch: number, velocity: number, time?: number) {
        const e = { type: 'keyOn', data: [channel, pitch, velocity], time };
        this.port.postMessage(e);
    }
    keyOff(channel: number, pitch: number, velocity: number, time?: number) {
        const e = { type: 'keyOff', data: [channel, pitch, velocity], time };
        this.port.postMessage(e);
    }

    get hasAccInput() {
        return this.#hasAccInput;
    }

    propagateAcc(
        accelerationIncludingGravity: NonNullable<
            DeviceMotionEvent['accelerationIncludingGravity']
        >,
        invert: boolean = false
    ) {
        if (!accelerationIncludingGravity) return;
        const { x, y, z } = accelerationIncludingGravity;
        this.fCommunicator.setAcc({ x: x!, y: y!, z: z! }, invert);
    }

    get hasGyrInput() {
        return this.#hasGyrInput;
    }

    propagateGyr(
        event: Pick<DeviceOrientationEvent, 'alpha' | 'beta' | 'gamma'>
    ) {
        if (!event) return;
        const { alpha, beta, gamma } = event;
        this.fCommunicator.setGyr({
            alpha: alpha!,
            beta: beta!,
            gamma: gamma!
        });
    }

    /**
     * `time` is in AudioContext seconds; see `midiMessage`.
     *
     * Unlike a note, a negative `time` throws instead of arriving late, and
     * nothing is sent. `AudioParam.setValueAtTime` is what rejects it, which
     * is why that call comes first. A node of the shared processor module,
     * which has no AudioParam, refuses it the same way.
     */
    setParamValue(path: string, value: number, time?: number) {
        const resolved = this.fParamAliases[path] || path;
        if (this.fParamValues) {
            if (time !== undefined && !(Number.isFinite(time) && time >= 0))
                throw new RangeError(
                    `Faust: setParamValue time must be a finite time from 0 on, not ${time}`
                );
            // Written now, whatever `time`: there is no AudioParam to hold
            // the value until then
            this.fParamValues[resolved] = value;
        }
        // The AudioParam first, because it is the half that can refuse:
        // `setValueAtTime` throws on a negative or NaN time. Posting first
        // would leave the DSP holding a value the AudioParam rejected, with
        // the caller seeing only the exception.
        //
        // Both are written so they stay in step: `getParamValue` and any later
        // automation start from this value. The processor reads that
        // automation per sample, so message and AudioParam agree on the value
        // and the frame, and whichever the DSP sees second is a no-op.
        const param = this.parameters.get(resolved);
        if (param)
            param.setValueAtTime(value, time ?? this.context.currentTime);
        // The node's write supersedes whatever the audio thread wrote before
        delete this.fAudioThreadValues[resolved];
        this.port.postMessage({
            type: 'param',
            data: { path: resolved, value },
            time
        });
    }
    getParamValue(path: string) {
        const resolved = this.fParamAliases[path] || path;
        // Written on the audio thread since the node last wrote it
        if (resolved in this.fAudioThreadValues)
            return this.fAudioThreadValues[resolved];
        // Otherwise the AudioParam: the node's own writes, automation included
        const param = this.parameters.get(resolved);
        if (param) return param.value;
        // A node of the shared module, which keeps them itself
        return this.fParamValues?.[resolved] ?? 0;
    }

    getParams() {
        return this.fInputsItems;
    }
    getMeta() {
        return this.fJSONDsp;
    }
    getJSON() {
        return JSON.stringify(this.getMeta());
    }
    getUI() {
        return this.fJSONDsp.ui;
    }
    getDescriptors() {
        return this.fDescriptor;
    }

    init() {
        this.fAudioThreadValues = {};
        this.port.postMessage({ type: 'init' });
    }

    instanceInit() {
        this.fAudioThreadValues = {};
        this.port.postMessage({ type: 'instanceInit' });
    }

    instanceClear() {
        this.port.postMessage({ type: 'instanceClear' });
    }

    instanceConstants() {
        this.port.postMessage({ type: 'instanceConstants' });
    }

    instanceResetUserInterface() {
        this.fAudioThreadValues = {};
        this.port.postMessage({ type: 'instanceResetUserInterface' });
    }

    start() {
        this.port.postMessage({ type: 'start' });
    }

    stop() {
        this.port.postMessage({ type: 'stop' });
    }

    destroy() {
        this.port.postMessage({ type: 'destroy' });
        this.port.close();
    }
}

/**
 * Monophonic AudioWorkletNode
 */
export class FaustMonoAudioWorkletNode
    extends FaustAudioWorkletNode<false>
    implements IFaustMonoWebAudioDsp
{
    onprocessorerror = (e: Event) => {
        // console.error("Error from " + this.fJSONDsp.name + " FaustMonoAudioWorkletNode");
        throw e;
    };

    constructor(
        context: BaseAudioContext,
        options: Partial<FaustAudioWorkletNodeOptions<false>> &
            Pick<FaustAudioWorkletNodeOptions<false>, 'processorOptions'>
    ) {
        super(
            context,
            options.processorOptions.name,
            options.processorOptions.factory,
            options
        );
    }
}

/**
 * Polyphonic AudioWorkletNode
 */
export class FaustPolyAudioWorkletNode
    extends FaustAudioWorkletNode<true>
    implements IFaustPolyWebAudioDsp
{
    private fJSONEffect: FaustDspMeta | null;
    /** The number of sounding voices, as last reported by the processor. */
    private fNumActiveVoices = 0;

    onprocessorerror = (e: Event) => {
        // console.error("Error from " + this.fJSONDsp.name + " FaustPolyAudioWorkletNode");
        throw e;
    };

    private handleActiveVoices = (e: MessageEvent) => {
        if (e.data.type === 'active-voices')
            this.fNumActiveVoices = e.data.value;
    };

    constructor(
        context: BaseAudioContext,
        options: Partial<FaustAudioWorkletNodeOptions<true>> &
            Pick<FaustAudioWorkletNodeOptions<true>, 'processorOptions'>
    ) {
        super(
            context,
            options.processorOptions.name,
            options.processorOptions.voiceFactory,
            options
        );

        this.fJSONEffect = options.processorOptions.effectFactory
            ? JSON.parse(options.processorOptions.effectFactory.json)
            : null;

        if (this.fJSONEffect) {
            FaustBaseWebAudioDsp.parseUI(this.fJSONEffect.ui, this.fUICallback);
        }

        this.port.addEventListener('message', this.handleActiveVoices);
    }

    // Public API
    // `keyOn` and `keyOff` are inherited: the base posts the same message,
    // which the processor routes to the polyphonic DSP.

    allNotesOff(hard: boolean) {
        // Its own message: a CC 123 would only end the voices of one channel
        const e = { type: 'allNotesOff', data: hard };
        this.port.postMessage(e);
    }

    // The DSP runs on the audio thread, which reports the count when it
    // changes: this is its value at the end of the latest such block
    getNumActiveVoices() {
        return this.fNumActiveVoices;
    }

    getMeta() {
        const o = this.fJSONDsp;
        const e = this.fJSONEffect;
        const r = { ...o };
        if (e) {
            r.ui = [
                {
                    type: 'tgroup',
                    label: 'Sequencer',
                    items: [
                        { type: 'vgroup', label: 'Instrument', items: o.ui },
                        { type: 'vgroup', label: 'Effect', items: e.ui }
                    ]
                }
            ];
        } else {
            r.ui = [
                {
                    type: 'tgroup',
                    label: 'Polyphonic',
                    items: [{ type: 'vgroup', label: 'Voices', items: o.ui }]
                }
            ];
        }
        return r as FaustDspMeta;
    }

    getJSON() {
        return JSON.stringify(this.getMeta());
    }

    getUI() {
        return this.getMeta().ui;
    }
}
