/**
 * @module faust-pwa
 * High-level controller around a Faust DSP node for Web Audio apps.
 *
 * ## Public surface
 * - {@link createFaustPWA} – factory function (recommended entry point)
 * - {@link FaustPWA} – class (advanced use). Methods marked @public are supported.
 *
 * ## Private surface
 * Any symbol/method/field marked `@private` or not listed as @public is internal.
 * Names prefixed with `f` (e.g. `fFaustNode`) are implementation details.
 *
 * ## Emitted events
 * Instances emit the following CustomEvent names via {@link FaustPWA#on}:
 * - `created` — when the DSP node and (optional) UI are created.
 * - `started` — when audio/MIDI/sensors are activated.
 * - `stopped` — when audio/MIDI/sensors are deactivated.
 * - `destroy` — after teardown completes.
 * - `error` — when an operational error occurs; payload in `event.detail.error`.
 *
 * ## iOS
 * Whatever has to happen inside a user activation (resuming the context,
 * asking for the motion sensors) is started synchronously by
 * {@link FaustPWA#resumeAudioContext} and {@link FaustPWA#activateMIDISensors}:
 * call them first in a `touchend`, `click` or `keydown` handler, before
 * anything is awaited. `create-node.js` is imported statically for that
 * reason: a dynamic import before the permission request is an `await` that
 * some iOS versions take as the end of the user activation.
 */

import { createFaustNode, createFaustUI, createKey2MIDI, connectToAudioInput, requestPermissions } from "./create-node.js";

/**
 * The input channels of the DSP of a node. Not `numberOfInputs`, which
 * counts Web Audio ports: a ScriptProcessorNode always has one, whatever the
 * DSP.
 *
 * @param {{ getNumInputs?: () => number } | null} node
 * @returns {number}
 */
const dspInputs = (node) => (node && typeof node.getNumInputs === "function" ? node.getNumInputs() : 0);

/**
 * @typedef {import("./faustwasm").FaustAudioWorkletNode} FaustAudioWorkletNode
 * @typedef {import("./faustwasm").FaustDspMeta} FaustDspMeta
 * @typedef {import("./faustwasm").FaustUIDescriptor} FaustUIDescriptor
 * @typedef {import("./faustwasm").FaustUIGroup} FaustUIGroup
 * @typedef {import("./faustwasm").FaustUIItem} FaustUIItem
 */

/**
 * @typedef FaustPWAOptions
 * @property {string} dspName - DSP name string for createFaustNode (required).
 * @property {number} [voices=0] - Polyphony: 0 for mono, >0 for poly.
 * @property {boolean} [useScriptProcessor=false] - Fallback to ScriptProcessorNode mode.
 * @property {number} [bufferSize=512] - Buffer size for ScriptProcessorNode mode.
 * @property {HTMLElement | null} uiContainer - Where to render the Faust UI (optional).
 * @property {string | null} [audioSessionType] - The `navigator.audioSession.type` to set
 *   (Safari only), or `null` to leave it alone. By default "playback", or
 *   "play-and-record" for a DSP with inputs: both keep the sound when the
 *   iPhone's ring/silent switch is on silent, which mutes Web Audio otherwise.
 */

/**
 * FaustPWA class to manage Faust DSP with PWA features (service worker, MIDI, sensors, keyboard).
 */
export class FaustPWA {

    /**
    * @param {FaustPWAOptions} options;
    */

    constructor(options) {

        /** @private internal activation flags */
        this.fActive = { midi: false, sensors: false };

        /** @type {FaustPWAOptions} */
        this.fOptions = {
            voices: 0,
            useScriptProcessor: undefined,
            bufferSize: 512,
            uiContainer: null,
            ...options,
        };

        /** @type {AudioContext} */
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        this.fAudioContext = this.fOptions.audioContext || new AudioCtx({ latencyHint: 0.00001 })
        this.fAudioContext.destination.channelInterpretation = "discrete";
        this.fAudioContext.suspend();

        /** @type {FaustAudioWorkletNode | null} */
        this.fFaustNode = null;

        // Event system
        this.fEvents = new EventTarget();

        // MIDI and Sensor handlers state
        this.fActive.sensors = false;
        this.fActive.midi = false;
        this.fActive.audioConnected = false;

        /**
         * The activation in progress or done: `done` once it has ended. The
         * calls made while it runs (the click of the tap whose touchend
         * started it) share its promise; a gesture after it has ended only
         * opens a microphone that failed to open.
         * @private @type {{ promise: Promise<void>, done: boolean } | null}
         */
        this.fActivation = null;

        /**
         * Counts the deactivations: an activation that finds it changed when
         * the permission answer comes was overtaken by the page being hidden.
         * @private @type {number}
         */
        this.fGeneration = 0;

        /**
         * The sensor permission request in flight, or its answer: kept
         * whatever the visibility of the page when it comes, and reused.
         * Null before any request, and after one that got no answer.
         * @private @type {Promise<string> | null}
         */
        this.fPermission = null;

        /**
         * Outcome of the last sensor permission request, undefined before any.
         * @private @type {"granted" | "denied" | "prompt" | "not-required" | undefined}
         */
        this.fSensorPermission = undefined;

        /**
         * The microphone opening in flight, or its connected source: shared by
         * close taps, reused once connected, dropped when it fails so that the
         * next gesture tries again.
         * @private @type {Promise<MediaStreamAudioSourceNode | null> | null}
         */
        this.fAudioInput = null;

        // Keyboard to MIDI handing
        this.fKeyboard2MIDI = null;

        /**
         * The MIDI inputs connected, whether they should be, and the notes
         * they hold, as channel << 7 | pitch: released before they are
         * disconnected, since their note off would come to no listener.
         * @private
         */
        this.fMIDIInputs = [];
        this.fMIDIListening = false;
        /** @private @type {Set<number>} */
        this.fMIDINotes = new Set();

        /** @type {import("./faust-ui/index").FaustUI | null} */
        this.fFaustUI = null;

        /**
         * Registers the service worker.
         */
        if ("serviceWorker" in navigator) {
            const register = () => {
                navigator.serviceWorker.register("./service-worker.js")
                    .then(reg => console.log("Service Worker registered", reg))
                    .catch(err => console.log("Service Worker registration failed", err));
            };
            // index.js imports this module dynamically, so the load event has
            // usually fired already: a listener alone would never run.
            if (document.readyState === "complete") register();
            else window.addEventListener("load", register);
        }
    }

    // Function to start MIDI
    startMIDI() {
        this.fMIDIListening = true;
        // Check if the browser supports the Web MIDI API
        if (navigator.requestMIDIAccess) {
            navigator.requestMIDIAccess().then(
                midiAccess => {
                    // Stopped while access was being granted
                    if (!this.fMIDIListening) return;
                    console.log("MIDI Access obtained.");
                    this.fMIDIInputs = [...midiAccess.inputs.values()];
                    for (const input of this.fMIDIInputs) {
                        input.onmidimessage = (event) => this.receiveMIDI(event.data);
                        console.log(`Connected to input: ${input.name}`);
                    }
                },
                () => console.error("Failed to access MIDI devices.")
            );
        } else {
            console.log("Web MIDI API is not supported in this browser.");
        }
    }

    /**
     * Pass a message from a MIDI input to the DSP, keeping track of the
     * notes it holds.
     * @private
     * @param {Uint8Array | number[]} data
     */
    receiveMIDI(data) {
        const status = data[0] & 0xf0;
        const note = ((data[0] & 0x0f) << 7) | data[1];
        if (status === 0x90 && data[2] > 0) this.fMIDINotes.add(note);
        // A note on at velocity 0 is a note off
        else if (status === 0x80 || status === 0x90) this.fMIDINotes.delete(note);
        this.fFaustNode.midiMessage(data);
    }

    // Function to stop MIDI
    stopMIDI() {
        this.fMIDIListening = false;
        // Release first the notes the inputs hold: once disconnected, their
        // note off would come to no listener, and they would sound on
        for (const note of this.fMIDINotes) this.fFaustNode.midiMessage([0x80 | (note >> 7), note & 0x7f, 0]);
        this.fMIDINotes.clear();
        for (const input of this.fMIDIInputs) {
            input.onmidimessage = null;
            console.log(`Disconnected from input: ${input.name}`);
        }
        this.fMIDIInputs = [];
    }

    // Function to start Keyboard to MIDI
    startKeyboard2MIDI() {
        // Played on the received channel, so that it is heard once one is chosen
        this.fKeyboard2MIDI = createKey2MIDI((event) => this.fFaustNode.midiMessage(event),
            this.fFaustNode.getMidiChannel() || 1);
        this.fKeyboard2MIDI.start();
    }

    // Function to stop Keyboard to MIDI
    stopKeyboard2MIDI() {
        this.fKeyboard2MIDI.stop();
        this.fKeyboard2MIDI = null;
    }

    /**
     * Dispatch a custom event.
     * @param {string} type
     * @param {any} detail
     * @private
     */
    dispatch(type, detail = undefined) {
        this.fEvents.dispatchEvent(new CustomEvent(type, { detail, bubbles: false, composed: true }));
    }

    // Public API

    // ---------------------- Event API ---------------------------------

    /**
     * Add a listener for a custom event.
     * @param {string} type
     * @param {(e: CustomEvent) => void} handler
     */
    on(type, handler) {
        this.fEvents.addEventListener(type, handler);
    }

    /**
     * Remove a listener for a custom event.
     * @param {string} type
     * @param {(e: CustomEvent) => void} handler
     */
    off(type, handler) {
        this.fEvents.removeEventListener(type, handler);
    }

    // ---------------------- Audio/MIDI/Sensors API ---------------------------------

    // Getters for AudioContext
    get audioContext() {
        return this.fAudioContext;
    }

    // Getter for FaustNode
    get faustNode() {
        return this.fFaustNode;
    }

    /**
     * Choose the default audio backend for the current runtime.
     *
     * AudioWorklet is always preferred. ScriptProcessor is only requested up
     * front when the runtime has no AudioWorklet support at all (iOS before
     * 14.5). When creating the AudioWorklet node throws, `createFaustNode`
     * retries with ScriptProcessor; an AudioWorklet node that is created but
     * stays silent is not detected. The explicit `useScriptProcessor` option
     * still overrides this default.
     *
     * @returns {boolean} True only when AudioWorklet is unavailable.
     */
    shouldUseScriptProcessor() {
        return !this.fAudioContext.audioWorklet;
    }

    /**
     * Prime iOS audio output inside the same user gesture used to resume audio.
     *
     * Some iOS versions report a resumed AudioContext while the hardware output
     * path remains locked until a source node is started from the activation
     * gesture. A one-sample silent buffer is enough to unlock that path without
     * producing audible sound. Failure is non-fatal because this is only a
     * compatibility assist.
     */
    unlockAudioOutput() {
        try {
            const buffer = this.fAudioContext.createBuffer(1, 1, this.fAudioContext.sampleRate);
            const source = this.fAudioContext.createBufferSource();
            const gain = this.fAudioContext.createGain();
            gain.gain.value = 0;
            source.buffer = buffer;
            source.connect(gain).connect(this.fAudioContext.destination);
            source.start(0);
            source.stop(this.fAudioContext.currentTime + 0.01);
        } catch (error) {
            console.warn("Silent audio unlock failed.", error);
        }
    }

    /**
     * Set `navigator.audioSession.type` (Safari 16.4 and later).
     *
     * iOS gives Web Audio the "ambient" session by default, which the
     * ring/silent switch mutes: on a phone set to silent, the app plays
     * nothing. "playback" and "play-and-record" are not muted. A DSP with
     * inputs gets "play-and-record", the type its microphone needs. The
     * `audioSessionType` option overrides the choice, `null` disables it.
     */
    setAudioSessionType() {
        const session = navigator.audioSession;
        if (!session || this.fOptions.audioSessionType === null) return;
        const type = this.fOptions.audioSessionType
            ?? (dspInputs(this.fFaustNode) > 0 ? "play-and-record" : "playback");
        try {
            if (session.type !== type) session.type = type;
        } catch (error) {
            console.warn(`Cannot set the audio session type to "${type}".`, error);
        }
    }

    /**
     * Resume the AudioContext. Its work is started synchronously: call it
     * first in a user activation handler.
     *
     * Also resumes from "interrupted", the non-standard state iOS leaves the
     * context in after a phone call, Siri, a locked screen or the app going to
     * the background: checking only for "suspended" leaves it silent until the
     * app is relaunched.
     *
     * @returns {Promise<AudioContextState | string>} the state once resumed
     */
    resumeAudioContext() {
        const state = this.fAudioContext.state;
        if (state === 'running' || state === 'closed') return Promise.resolve(state);
        this.unlockAudioOutput();
        return this.fAudioContext.resume().then(() => {
            console.log('AudioContext resumed successfully');
            return this.fAudioContext.state;
        }).catch(error => {
            console.error('Error when resuming AudioContext:', error);
            throw error;
        });
    }

    /**
     * Suspend the AudioContext, from "interrupted" too: suspending it before
     * the page is hidden and resuming it when it is shown again is what WebKit
     * advises against a context iOS does not bring back by itself.
     */
    async suspendAudioContext() {
        const state = this.fAudioContext.state;
        if (state === 'running' || state === 'interrupted') {
            try {
                await this.fAudioContext.suspend();
            } catch (error) {
                console.warn('Error when suspending AudioContext:', error);
            }
        }
    }

    /**
     * Activate the audio output, the sensors, MIDI and the audio input.
     *
     * Call it first in a user activation handler: the sensor permission
     * request is made synchronously, before anything is awaited, which is
     * the only order every iOS version accepts. The several events of one tap,
     * and every later tap, share one activation: the permission is asked once,
     * the microphone opened once. If the permission request failed without an
     * answer (no user activation), the next gesture makes it again; if the
     * microphone failed to open, the next gesture opens it, and only it.
     *
     * @returns {Promise<void>}
     */
    activateMIDISensors() {
        return this.activate(true);
    }

    /**
     * Activate again after the page was hidden, without a user activation:
     * once the sensor permission has been asked and answered (or while the
     * answer is still to come), reusing that answer, since asking needs a
     * user activation. Before that, the next gesture activates.
     *
     * @returns {Promise<void>}
     */
    reactivateMIDISensors() {
        if (!this.fPermission) return Promise.resolve();
        return this.activate(false);
    }

    /**
     * Start an activation, or join the one running.
     *
     * Every call made while an activation runs shares its promise: the click
     * that follows the touchend of one tap must not do anything more, least
     * of all once the page has been hidden in the meantime. A microphone is
     * opened by an activation from a gesture, and tried again only by a
     * gesture after that activation has ended (after the failure), in the
     * current generation, never by the page being shown again.
     *
     * @private
     * @param {boolean} gesture - whether a user activation called
     * @returns {Promise<void>}
     */
    activate(gesture) {
        const current = this.fActivation;
        if (current && !current.done) return current.promise;
        if (current) return gesture ? this.openAudioInput().then(() => { }) : Promise.resolve();
        /** @type {{ promise: Promise<void>, done: boolean }} */
        const activation = { promise: Promise.resolve(), done: false };
        this.fActivation = activation;
        activation.promise = this.activateMIDISensorsAux(this.fGeneration, gesture).then(
            (answer) => {
                activation.done = true;
                // No answer to the permission request: the next gesture asks again
                if (answer === "prompt" && this.fActivation === activation) this.fActivation = null;
            },
            (error) => {
                activation.done = true;
                if (this.fActivation === activation) this.fActivation = null;
                console.error("Error when activating MIDI and sensors:", error);
                this.dispatch('error', { error });
            }
        );
        return activation.promise;
    }

    /**
     * The sensor permission, asked at most once: a request in flight is
     * shared, an answer kept and reused, and only no answer (no user
     * activation) lets the next call ask again. When it has to ask, it does
     * so synchronously: call it inside a user activation.
     *
     * @private
     * @returns {Promise<string>}
     */
    askSensorPermission() {
        if (!this.fPermission) {
            this.fPermission = requestPermissions().then((answer) => {
                this.fSensorPermission = answer;
                if (answer === "prompt") this.fPermission = null;
                return answer;
            });
        }
        return this.fPermission;
    }

    /**
     * Connect the microphone to a DSP that has input channels, once: on iOS a
     * new capture mutes the previous one, and each connection adds its level.
     * Close taps share the opening in flight; one that failed (a device busy,
     * a permission dismissed) is forgotten, so that the next gesture tries
     * again.
     *
     * @private
     * @returns {Promise<MediaStreamAudioSourceNode | null>}
     */
    openAudioInput() {
        if (dspInputs(this.fFaustNode) === 0) return Promise.resolve(null);
        if (!this.fAudioInput) {
            this.fAudioInput = connectToAudioInput(this.fAudioContext, null, this.fFaustNode, null)
                .catch((error) => {
                    this.fAudioInput = null;
                    console.error("Error when connecting audio input:", error);
                    return null;
                });
        }
        return this.fAudioInput;
    }

    /**
     * @private
     * @param {number} generation - this.fGeneration when the activation began
     * @param {boolean} gesture - whether a user activation started it
     * @returns {Promise<string>} the answer to the sensor permission
     */
    async activateMIDISensorsAux(generation, gesture) {
        // First, before any await
        const permission = this.askSensorPermission();

        // Connect the Faust node to the audio output before optional permissions
        // so a denied MIDI/sensor/input permission cannot leave a synth silent.
        if (!this.fActive.audioConnected) {
            this.fFaustNode.connect(this.fAudioContext.destination);
            this.fActive.audioConnected = true;
        }

        const answer = await permission;

        // Hidden while the answer was awaited: it is kept, and the listeners
        // wait for the page to be shown again (reactivateMIDISensors)
        if (generation !== this.fGeneration) return answer;

        // Activate sensor listeners
        if (!this.fActive.sensors) {
            await this.fFaustNode.startSensors();
            this.fActive.sensors = true;
        }

        // Initialize the MIDI setup
        if (!this.fActive.midi) {
            this.startMIDI();
            this.startKeyboard2MIDI();
            this.fActive.midi = true;
        }

        // From a gesture only: shown again, a microphone that failed waits
        // for one (a connected one stays connected)
        if (gesture) await this.openAudioInput();

        return answer;
    }

    // Function to deactivate MIDI and Sensors on user interaction
    async deactivateMIDISensors() {

        // The next activation starts afresh, and one still waiting for the
        // permission answer will not start the listeners
        this.fActivation = null;
        this.fGeneration += 1;

        // Deactivate sensor listeners
        if (this.fActive.sensors) {
            this.fFaustNode.stopSensors();
            this.fActive.sensors = false;
        }

        // Deactivate the MIDI setup: the keyboard releases the notes it holds
        if (this.fActive.midi && this.fOptions.voices > 0) {
            this.stopMIDI();
            this.stopKeyboard2MIDI();
            this.fActive.midi = false;
        }
    }

    /**
     * Load and initialize the Faust node and (optionally) UI.
     * @returns {Promise<void>}
     */
    async create() {

        try {
            // Create the Faust node
            const result = await createFaustNode(
                this.fAudioContext,
                this.fOptions.dspName,
                this.fOptions.voices ?? 0,
                this.fOptions.useScriptProcessor ?? this.shouldUseScriptProcessor(),
                this.fOptions.bufferSize ?? 512
            );

            this.fFaustNode = result.faustNode;  // Assign to the global variable
            if (!this.fFaustNode) throw new Error("Faust DSP not compiled");

            // Once the node is known: its inputs decide the type
            this.setAudioSessionType();

            // '?midichannel=N' in the page URL overrides the DSP's
            // [midichannel:N] option: receive only MIDI channel N (1..16, 0 for all)
            const midiChannel = new URLSearchParams(window.location.search).get("midichannel");
            if (midiChannel !== null) this.fFaustNode.setMidiChannel(Number(midiChannel));

            // Create the Faust UI
            this.fFaustUI = await createFaustUI(this.fOptions.uiContainer, this.fFaustNode);

            this.dispatch('created', {
                workletName: result.workletName,
                sampleRate: result.sampleRate,
                voices: this.fOptions.voices ?? 0,
            });

        } catch (err) {
            this.dispatch('error', { error: err });
            throw err;
        }
    }

    /**
     * Fully disposes audio resources and UI.
     * @returns {Promise<void>}
     */
    async destroy() {
        // Cleanup MIDI and Sensors
        this.stop();
        this.fFaustNode.destroy();

        // Remove the UI listeners on the window, and the container createFaustUI appended
        if (this.fFaustUI) {
            this.fFaustUI.destroy();
            this.fFaustUI.DOMroot.remove();
            this.fFaustUI = null;
        }
        this.dispatch('destroy', {});
    }

    /**
    * Start audio: resumes AudioContext if needed and connects to destination.
    * @returns {Promise<void>}
    */
    async start() {
        // Both started before anything is awaited, so that both happen inside
        // the user activation that called start()
        const resumed = this.resumeAudioContext();
        const activated = this.activateMIDISensors();
        await resumed;
        await activated;

        // Dispatch the started event
        this.dispatch('started', { when: this.audioContext.currentTime });
    }

    /**
    * Stop audio: disconnects from destination but keeps node allocated.
    */
    stop() {

        // Deactivate MIDI and Sensors
        this.deactivateMIDISensors();
        this.fFaustNode.stop();

        // Dispatch the stopped event
        this.dispatch('stopped', { when: this.audioContext.currentTime });
    }
}

/**
 * Factory to create a {@link FaustPWA} instance.
 * @function
 * @public
 * @param {FaustPWAOptions} options
 * @returns {FaustPWA}
 */
export function createFaustPWA(options) {
    return new FaustPWA(options);
}
