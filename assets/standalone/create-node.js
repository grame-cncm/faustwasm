// @ts-check

/**
 * @typedef {{ dspModule: WebAssembly.Module; dspMeta: FaustDspMeta; effectModule?: WebAssembly.Module; effectMeta?: FaustDspMeta; mixerModule?: WebAssembly.Module }} FaustDspDistribution
 * @typedef {import("./faustwasm").FaustDspMeta} FaustDspMeta
 * @typedef {import("./faustwasm").FaustMonoAudioWorkletNode} FaustMonoAudioWorkletNode
 * @typedef {import("./faustwasm").FaustPolyAudioWorkletNode} FaustPolyAudioWorkletNode
 * @typedef {import("./faustwasm").FaustMonoScriptProcessorNode} FaustMonoScriptProcessorNode
 * @typedef {import("./faustwasm").FaustPolyScriptProcessorNode} FaustPolyScriptProcessorNode
 * @typedef {FaustMonoAudioWorkletNode | FaustPolyAudioWorkletNode | FaustMonoScriptProcessorNode | FaustPolyScriptProcessorNode} FaustNode
 */

/**
 * The URL of a file generated next to this module.
 *
 * Resolved against this module rather than the page, which is the same for
 * a page next to it and lets a page elsewhere use it: the remote control in
 * `remote/` plays the DSP generated at the top.
 *
 * @param {string} path - Relative to this module.
 * @returns {string}
 */
const asset = (path) => new URL(path, import.meta.url).href;

/**
 * Compile a standalone `.wasm` asset into a WebAssembly module.
 *
 * `WebAssembly.compileStreaming(fetch(url))` is preferred because it lets the
 * browser compile while bytes are still downloading, but it is strict about the
 * response being a real wasm response, notably `Content-Type: application/wasm`.
 * Standalone/PWA deployments often go through static file servers or service
 * worker caches that preserve or invent a generic MIME type such as
 * `application/octet-stream`. Some iOS Safari/PWA versions then reject the
 * streaming path even though the bytes are valid wasm.
 *
 * The ArrayBuffer fallback compiles the same bytes after download and does not
 * depend on the HTTP MIME type, making generated PWAs more tolerant of hosting
 * and cache configuration.
 *
 * @param {string} url - Relative URL of the wasm asset to compile.
 * @returns {Promise<WebAssembly.Module>} Compiled WebAssembly module.
 */
const compileWasmModule = async (url) => {
    const response = await fetch(url);
    if (WebAssembly.compileStreaming) {
        try {
            return await WebAssembly.compileStreaming(Promise.resolve(response.clone()));
        } catch (error) {
            console.warn(`compileStreaming failed for ${url}, falling back to ArrayBuffer compilation.`, error);
        }
    }
    return WebAssembly.compile(await response.arrayBuffer());
};

/**
 * Creates a Faust audio node for use in the Web Audio API.
 *
 * AudioWorklet is the primary backend. When it fails and the caller did not
 * explicitly request ScriptProcessor mode, creation is retried with
 * ScriptProcessorNode. This fallback is especially useful for iOS standalone
 * PWAs, where the page can load and the AudioContext can resume while
 * AudioWorklet processing still fails or stays silent on some OS/browser
 * combinations.
 *
 * @param {AudioContext} audioContext - The Web Audio API AudioContext to which the Faust audio node will be connected.
 * @param {string} [dspName] - The name of the DSP to be loaded.
 * @param {number} [voices] - The number of voices to be used for polyphonic DSPs.
 * @param {boolean} [sp] - Whether to create a ScriptProcessorNode instead of an AudioWorkletNode.
 * @param {number} [bufferSize] - ScriptProcessorNode buffer size, ignored by AudioWorkletNode.
 * @returns {Promise<{ faustNode: FaustNode | null; dspMeta: FaustDspMeta }>} - An object containing the Faust audio node and the DSP metadata.
 */
const createFaustNode = async (audioContext, dspName = "template", voices = 0, sp = false, bufferSize = 512) => {
    // Set to true if the DSP has an effect
    const FAUST_DSP_HAS_EFFECT = false;

    // Import necessary Faust modules and data
    const { FaustMonoDspGenerator, FaustPolyDspGenerator } = await import("./faustwasm/index.js");

    // Load DSP metadata from JSON
    /** @type {FaustDspMeta} */
    const dspMeta = await (await fetch(asset("./dsp-meta.json"))).json();

    // Compile the DSP module from WebAssembly binary data
    const dspModule = await compileWasmModule(asset("./dsp-module.wasm"));

    // Create an object representing Faust DSP with metadata and module
    /** @type {FaustDspDistribution} */
    const faustDsp = { dspMeta, dspModule };

    /** @type {FaustNode | null} */
    let faustNode = null;

    // Create either a polyphonic or monophonic Faust audio node based on the number of voices
    if (voices > 0) {

        // Try to load optional mixer and effect modules
        faustDsp.mixerModule = await compileWasmModule(asset("./mixer-module.wasm"));

        if (FAUST_DSP_HAS_EFFECT) {
            faustDsp.effectMeta = await (await fetch(asset("./effect-meta.json"))).json();
            faustDsp.effectModule = await compileWasmModule(asset("./effect-module.wasm"));
        }

        // Keep both backends behind the same closure so fallback recreates the
        // exact same DSP distribution with only the backend flag changed.
        const generator = new FaustPolyDspGenerator();
        const createPolyNode = (useScriptProcessor) => generator.createNode(
                audioContext,
                voices,
                dspName,
                { module: faustDsp.dspModule, json: JSON.stringify(faustDsp.dspMeta), soundfiles: {} },
                faustDsp.mixerModule,
                faustDsp.effectModule ? { module: faustDsp.effectModule, json: JSON.stringify(faustDsp.effectMeta), soundfiles: {} } : undefined,
                useScriptProcessor,
                bufferSize
            );
        try {
            faustNode = await createPolyNode(sp);
        } catch (error) {
            if (sp) throw error;
            console.warn("AudioWorklet creation failed, retrying with ScriptProcessorNode.", error);
            faustNode = await createPolyNode(true);
        }
    } else {
        // Keep both backends behind the same closure so fallback recreates the
        // exact same DSP distribution with only the backend flag changed.
        const generator = new FaustMonoDspGenerator();
        const createMonoNode = (useScriptProcessor) => generator.createNode(
                audioContext,
                dspName,
                { module: faustDsp.dspModule, json: JSON.stringify(faustDsp.dspMeta), soundfiles: {} },
                useScriptProcessor,
                bufferSize
            );
        try {
            faustNode = await createMonoNode(sp);
        } catch (error) {
            if (sp) throw error;
            console.warn("AudioWorklet creation failed, retrying with ScriptProcessorNode.", error);
            faustNode = await createMonoNode(true);
        }
    }

    // Return an object with the Faust audio node and the DSP metadata
    return { faustNode, dspMeta };
}

/**
 * Connects an audio input stream to a Faust WebAudio node.
 * 
 * @param {AudioContext} audioContext - The Web Audio API AudioContext to which the Faust audio node is connected.
 * @param {string} id - The ID of the audio input device to connect.
 * @param {FaustNode} faustNode - The Faust audio node to which the audio input stream will be connected.
 * @param {MediaStreamAudioSourceNode} oldInputStreamNode - The old audio input stream node to be disconnected from the Faust audio node.
 * @returns {Promise<MediaStreamAudioSourceNode>} - The new audio input stream node connected to the Faust audio node.
 */
async function connectToAudioInput(audioContext, id, faustNode, oldInputStreamNode) {
    // Create an audio input stream node
    const constraints = {
        audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            deviceId: id ? { exact: id } : undefined,
        },
    };
    // Get the audio input stream
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (stream) {
        if (oldInputStreamNode) oldInputStreamNode.disconnect();
        const newInputStreamNode = audioContext.createMediaStreamSource(stream);
        newInputStreamNode.connect(faustNode);
        return newInputStreamNode;
    } else {
        return oldInputStreamNode;
    }
};

/**
 * Creates a Faust UI for a Faust audio node.
 * 
 * @param {FaustAudioWorkletNode} faustNode
 * @returns {Promise<import("./faust-ui/index").FaustUI>} the UI, rendered in a container appended to divFaustUI
 */
async function createFaustUI(divFaustUI, faustNode) {
    const { FaustUI } = await import("./faust-ui/index.js");
    const $container = document.createElement("div");
    $container.style.margin = "0";
    $container.style.position = "absolute";
    $container.style.overflow = "auto";
    $container.style.display = "flex";
    $container.style.flexDirection = "column";
    $container.style.width = "100%";
    $container.style.height = "100%";
    divFaustUI.appendChild($container);
    const faustUI = new FaustUI({
        ui: faustNode.getUI(),
        root: $container,
        listenWindowMessage: false,
        listenWindowResize: true,
    });
    faustUI.paramChangeByUI = (path, value) => faustNode.setParamValue(path, value);
    faustNode.setOutputParamHandler((path, value) => faustUI.paramChangeByDSP(path, value));
    faustNode.setInputParamHandler((path, value) => faustUI.paramChangeByDSP(path, value));
    $container.style.minWidth = `${faustUI.minWidth}px`;
    $container.style.minHeight = `${faustUI.minHeight}px`;
    faustUI.resize();
    return faustUI;
};

/**
 * Request permission to use motion and orientation sensors.
 *
 * iOS (13 and later) only shows its permission prompt while a user activation
 * is current, and what counts as current has changed between iOS versions:
 * after an `await`, the request is granted a prompt on some versions and
 * rejected with `NotAllowedError` on others. So call this first in a
 * `touchend`, `click` or `keydown` handler, before anything is awaited, and
 * await only its result. For the same reason both requests are made here
 * synchronously, rather than the second after the first has been answered:
 * iOS asks once for both (Motion & Orientation Access) and answers the second
 * from the same decision.
 *
 * @returns {Promise<"granted" | "denied" | "prompt" | "not-required">} the
 * outcome: "prompt" when the request failed without an answer (typically no
 * user activation), so that it can be made again on the next gesture;
 * "not-required" where the browser has no such permission (Android, desktop).
 */
function requestPermissions() {
    // Chrome (Android too) answers "denied" rather than throwing when there
    // is no user activation, for instance on the touchend that ends a scroll:
    // that is no answer either. Where navigator.userActivation is missing
    // (iOS before 16.4), a request without activation throws.
    const active = navigator.userActivation ? navigator.userActivation.isActive : true;
    /**
     * @param {any} EventClass - DeviceMotionEvent or DeviceOrientationEvent
     * @param {string} name - For the console
     * @returns {Promise<string> | null}
     */
    const request = (EventClass, name) => {
        if (typeof EventClass === "undefined" || typeof EventClass.requestPermission !== "function") return null;
        // The executor runs synchronously: the request is made now, and a
        // synchronous throw becomes a rejection
        return new Promise((resolve) => resolve(EventClass.requestPermission())).then(
            (state) => {
                if (state === "granted") {
                    console.log(`${name} sensor permission granted.`);
                } else if (!active) {
                    console.warn(`${name} sensor permission not asked: no user activation.`);
                    return "prompt";
                } else {
                    console.warn(`${name} sensor permission denied.`);
                }
                return state;
            },
            (error) => {
                console.error(`Error requesting ${name.toLowerCase()} sensor permission:`, error);
                return "prompt";
            }
        );
    };
    const requests = [
        request(window.DeviceMotionEvent, "Motion"),
        request(window.DeviceOrientationEvent, "Orientation"),
    ].filter((r) => r !== null);
    if (requests.length === 0) return Promise.resolve("not-required");
    return Promise.all(requests).then((states) =>
        states.includes("denied") ? "denied" : states.includes("prompt") ? "prompt" : "granted");
}

/**
 * Key2Midi: maps keyboard input to MIDI messages.
 */
class Key2Midi {
    static KEY_MAP = {
        a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7,
        y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ";": 16,
        z: "PREV", x: "NEXT", c: "VELDOWN", v: "VELUP"
    };

    constructor({ keyMap = Key2Midi.KEY_MAP, offset = 60, velocity = 100, channel = 1, handler = console.log } = {}) {
        this.keyMap = keyMap;
        this.offset = offset;
        this.velocity = velocity;
        // MIDI channel the notes are sent on, 1..16
        this.channel = channel;
        this.velMap = [20, 40, 60, 80, 100, 127];
        this.handler = handler;
        this.pressed = {};

        this.onKeyDown = this.onKeyDown.bind(this);
        this.onKeyUp = this.onKeyUp.bind(this);
    }

    start() {
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
    }

    stop() {
        // Release the notes still held first: their keyup would come to no
        // listener, and they would sound on (a page hidden mid-note)
        for (const key of Object.keys(this.pressed)) this.release(key);
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
    }

    onKeyDown(e) {
        const key = e.key.toLowerCase();
        if (this.pressed[key]) return;
        // Keep the channel of the note on: its note off goes to the same one,
        // even if the channel was changed while the key was held
        const channel = (this.channel - 1) & 0xf;
        this.pressed[key] = { channel };

        const val = this.keyMap[key];
        if (typeof val === "number") {
            const note = val + this.offset;
            // And its pitch: the octave may change before the key is released
            this.pressed[key].note = note;
            this.handler([0x90 | channel, note, this.velocity]);
        } else if (val === "PREV") {
            this.offset -= 1;
        } else if (val === "NEXT") {
            this.offset += 1;
        } else if (val === "VELDOWN") {
            const idx = Math.max(0, this.velMap.indexOf(this.velocity) - 1);
            this.velocity = this.velMap[idx];
        } else if (val === "VELUP") {
            const idx = Math.min(this.velMap.length - 1, this.velMap.indexOf(this.velocity) + 1);
            this.velocity = this.velMap[idx];
        }
    }

    onKeyUp(e) {
        this.release(e.key.toLowerCase());
    }

    /**
     * The note off of a held key, at the pitch and on the channel of its
     * note on.
     * @param {string} key
     */
    release(key) {
        const held = this.pressed[key];
        delete this.pressed[key];
        if (held && held.note !== undefined) this.handler([0x80 | held.channel, held.note, this.velocity]);
    }
}

/**
 * Creates a Key2Midi instance.
 * 
 * @param {function} handler - The function to handle MIDI messages.
 * @param {number} [channel] - The MIDI channel the notes are sent on, 1..16.
 * @returns {Key2Midi} - The Key2Midi instance.
 */
function createKey2MIDI(handler, channel = 1) {
    return new Key2Midi({ handler: handler, channel: channel });
}

// Export the functions
export { createFaustNode, createFaustUI, createKey2MIDI, connectToAudioInput, requestPermissions };

