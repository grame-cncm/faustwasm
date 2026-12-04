/**
 * The generated pages start audio and sensors inside the user activation.
 *
 * iOS shows the motion sensor permission prompt, and lets an AudioContext
 * resume, only while a user activation is current, and what ends it has
 * changed between iOS versions: an `await` before the request was enough on
 * some. A request made outside the activation is rejected; one made from an
 * event that grants none (`pointerdown`, `touchstart` for a finger) too, and
 * iOS may then deny the next one without asking. Chrome, Android included,
 * now has the same request, and answers "denied" instead of throwing.
 *
 * Checked on the files `faust2wasm -pwa` and `-standalone` write, imported as
 * the pages import them, against fakes of the browser. The pages start for
 * real: `index.js` runs, `FaustPWA.create()` and `createFaustNode` compile the
 * DSP and make an AudioWorklet node on the Web Audio fake of
 * `test/unit/web-audio.mjs`, whose processor runs in this process, so a tilt
 * of the fake accelerometer is heard by the DSP. Only the UI library is
 * replaced, in the generated directory, by a stub: it needs a DOM.
 *
 * The sensor permission is modelled the way the browsers keep it: asked
 * once, then remembered, and refused outside a user activation. `gesture()`
 * stands for the event dispatch of a tap: whatever runs synchronously inside
 * it runs inside the activation, and nothing else does. Each page test loads
 * a page of its own. As in `pwa-service-worker.test.mjs`, `navigator` is
 * redefined rather than assigned: Node 22 owns it as a getter-only accessor.
 */
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { outDir, runCliOk } from './runner.mjs';
import {
    BLOCK,
    FakeAudioContext as WebAudioContext,
    installWebAudio,
    renderNode
} from '../unit/web-audio.mjs';

const SAMPLE_RATE = 48000;

/** The DSP of the pages: a frequency on the accelerometer's x axis. */
const DSP = `import("stdfaust.lib");
freq = hslider("freq [acc: 0 0 -10 0 10]", 440, 200, 2000, 0.01);
process = os.osc(freq) * 0.1;
`;

/** What x = 5 gives on that mapping: halfway from 440 to 2000. */
const FREQ_AT_X5 = 1220;

/** Stands for the UI library, which needs a DOM. */
const FAUST_UI_STUB = `export class FaustUI {
    constructor({ ui, root }) {
        this.ui = ui;
        this.DOMroot = root;
        this.minWidth = 0;
        this.minHeight = 0;
    }
    resize() {}
    destroy() {}
    paramChangeByDSP() {}
}
`;

// ---------------------------------------------------------------------------
// The browser, faked

/** Whether a user activation is current. */
let inGesture = false;

/**
 * Run `fn` as the event dispatch of a tap runs it: inside a user activation.
 *
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
const gesture = (fn) => {
    inGesture = true;
    try {
        return fn();
    } finally {
        inGesture = false;
    }
};

/** Let every pending promise chain run to its end. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The sensor permission. `state` is what the browser remembers, `answer`
 * what the user will answer to the prompt, `requests` every request made,
 * with whether it was made inside a user activation. With `hold`, the prompt
 * stays up until `release()`: the user takes their time.
 *
 * @type {{ state: string, answer: string, requests: { kind: string, inGesture: boolean }[],
 *   hold: boolean, showing: Promise<string> | null, release: () => void }}
 */
const sensors = {
    state: 'prompt',
    answer: 'granted',
    requests: [],
    hold: false,
    showing: null,
    release: () => {}
};

/**
 * Which browser answers the request:
 * - `ios`: no `navigator.userActivation` (before 16.4); throws without one;
 * - `chrome`: `navigator.userActivation`; answers "denied" without one;
 * - `none`: no such permission (Firefox, older Chrome).
 *
 * @type {'ios' | 'chrome' | 'none'}
 */
let platform = 'ios';

/** @param {string} kind */
const makeRequestPermission = (kind) => () => {
    sensors.requests.push({ kind, inGesture });
    if (sensors.state !== 'prompt') return Promise.resolve(sensors.state);
    // One prompt for both: iOS asks for Motion & Orientation Access
    if (sensors.showing) return sensors.showing;
    if (!inGesture) {
        return platform === 'chrome'
            ? Promise.resolve('denied')
            : Promise.reject(
                  new DOMException(
                      'Requesting device orientation or motion access requires a user gesture to prompt',
                      'NotAllowedError'
                  )
              );
    }
    const answer = () => (sensors.state = sensors.answer);
    if (!sensors.hold) return Promise.resolve(answer());
    sensors.showing = new Promise((resolve) => {
        sensors.release = () => {
            sensors.showing = null;
            resolve(answer());
        };
    });
    return sensors.showing;
};

class FakeDeviceMotionEvent {}
class FakeDeviceOrientationEvent {}

/** @param {'ios' | 'chrome' | 'none'} p */
const setPlatform = (p) => {
    platform = p;
    /** @type {[any, string][]} */
    const classes = [
        [FakeDeviceMotionEvent, 'motion'],
        [FakeDeviceOrientationEvent, 'orientation']
    ];
    for (const [EventClass, kind] of classes) {
        EventClass.requestPermission =
            p === 'none' ? undefined : makeRequestPermission(kind);
    }
    fakeNavigator.userActivation =
        p === 'chrome'
            ? {
                  get isActive() {
                      return inGesture;
                  }
              }
            : undefined;
};

/** Every context created, in order. */
const contexts = [];

/**
 * The AudioContext of `test/unit/web-audio.mjs`, which makes real nodes, with
 * what the pages ask of a context besides, recorded.
 */
class PageAudioContext extends WebAudioContext {
    constructor() {
        super(SAMPLE_RATE);
        /** @type {string} */
        this.state = 'suspended';
        this.destination = {};
        /** @type {string[]} */
        this.calls = [];
        contexts.push(this);
    }
    resume() {
        this.calls.push('resume');
        this.state = 'running';
        return Promise.resolve();
    }
    suspend() {
        this.calls.push('suspend');
        this.state = 'suspended';
        return Promise.resolve();
    }
    createBuffer() {
        return {};
    }
    createBufferSource() {
        return { buffer: null, connect: (n) => n, start() {}, stop() {} };
    }
    createGain() {
        return { gain: { value: 1 }, connect: (n) => n };
    }
    createMediaStreamSource() {
        return { connect() {} };
    }
}

/** Every AudioWorklet node made, to find a page's node by its context. */
const createdNodes = [];

/**
 * A Faust node reduced to what FaustPWA calls. `inputs` is the DSP's input
 * channel count (`getNumInputs`), `ports` the node's Web Audio input ports
 * (`numberOfInputs`): a ScriptProcessorNode always has one, whatever the DSP.
 *
 * @param {{ inputs?: number, ports?: number }} [options]
 */
const makeNode = ({ inputs = 0, ports = inputs > 0 ? 1 : 0 } = {}) => ({
    numberOfInputs: ports,
    getNumInputs: () => inputs,
    /** @type {any[]} */
    connected: [],
    sensorsStarted: 0,
    sensorsStopped: 0,
    /** @type {number[][]} */
    midi: [],
    connect(destination) {
        this.connected.push(destination);
    },
    startSensors() {
        this.sensorsStarted += 1;
    },
    stopSensors() {
        this.sensorsStopped += 1;
    },
    midiMessage(data) {
        this.midi.push([...data]);
    },
    getMidiChannel() {
        return 0;
    },
    stop() {}
});

/**
 * The microphone: `calls` openings asked, the next `failures` of which fail
 * (a device busy, say); with `hold`, an opening waits for `release()`.
 *
 * @type {{ calls: number, failures: number, hold: boolean, release: () => void }}
 */
const microphone = { calls: 0, failures: 0, hold: false, release: () => {} };

/** @type {any} */
const fakeNavigator = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    userActivation: undefined,
    audioSession: undefined,
    mediaDevices: {
        getUserMedia: () => {
            microphone.calls += 1;
            if (microphone.failures > 0) {
                microphone.failures -= 1;
                return Promise.reject(
                    new DOMException(
                        'Could not start audio source',
                        'NotReadableError'
                    )
                );
            }
            if (!microphone.hold) return Promise.resolve({});
            return new Promise((resolve) => {
                microphone.release = () => resolve({});
            });
        }
    }
};

/** Listeners added to the window and the document, by event type. */
const windowListeners = new Map();
const documentListeners = new Map();

/** @param {Map<string, Function[]>} map */
const listenersOf = (map) => ({
    addEventListener(type, listener) {
        if (!map.has(type)) map.set(type, []);
        map.get(type)?.push(listener);
    },
    removeEventListener(type, listener) {
        const list = map.get(type) ?? [];
        const i = list.indexOf(listener);
        if (i >= 0) list.splice(i, 1);
    }
});

/** @param {Map<string, Function[]>} map */
const copyOf = (map) =>
    new Map([...map].map(([type, list]) => [type, [...list]]));

/** An element with what the pages touch. */
const makeElement = (id = '') => ({
    id,
    style: {},
    hidden: false,
    disabled: false,
    textContent: '',
    onclick: null,
    appendChild() {},
    remove() {}
});

/** Elements by id, created on demand, the same object for the same id. */
const elements = new Map();

/** @type {any} */
const fakeDocument = {
    ...listenersOf(documentListeners),
    readyState: 'complete',
    visibilityState: 'visible',
    title: '',
    getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
    },
    createElement: () => makeElement()
};

/** Dispatch a key event to the window's listeners. */
const key = (type, k) => {
    for (const listener of [...(windowListeners.get(type) ?? [])])
        listener({ key: k });
};

/** Tilt the accelerometer: x, the rest flat. */
const tilt = (x) => {
    for (const listener of [...(windowListeners.get('devicemotion') ?? [])])
        listener({ accelerationIncludingGravity: { x, y: 0, z: 9.81 } });
};

/** The page is hidden or shown. */
const visibility = async (state) => {
    fakeDocument.visibilityState = state;
    for (const listener of [...(documentListeners.get('visibilitychange') ?? [])])
        listener({});
    await settle();
};

/** The frequency the DSP has, once a block has carried what was sent. */
const heardFreq = (node) => {
    renderNode(node, BLOCK);
    const address = node.getParams().find((p) => p.endsWith('/freq'));
    return node.getParamValue(address);
};

/** @param {number} actual @param {number} expected */
const near = (actual, expected) =>
    assert.ok(
        Math.abs(actual - expected) < 0.5,
        `${actual} is not ${expected}`
    );

// ---------------------------------------------------------------------------
// The generated files

let pwaDir;
let standaloneDir;

/** `create-node.js` and `faust-pwa.js` of the PWA. */
let requestPermissions;
let createKey2MIDI;
let FaustPWA;

/** Every FaustPWA whose create() has completed, in order. */
const created = [];

/** Makes each load of a page a module of its own. */
let loads = 0;

const originalConsole = { ...console };

before(async () => {
    const dspDir = outDir('pwa-activation-dsp');
    fs.mkdirSync(dspDir, { recursive: true });
    const dspFile = path.join(dspDir, 'pwaacc.dsp');
    fs.writeFileSync(dspFile, DSP);
    pwaDir = outDir('pwa-activation');
    runCliOk('faust2wasm', [dspFile, pwaDir, '-pwa']);
    standaloneDir = outDir('pwa-activation-standalone');
    runCliOk('faust2wasm', [dspFile, standaloneDir, '-standalone']);
    for (const dir of [pwaDir, standaloneDir])
        fs.writeFileSync(path.join(dir, 'faust-ui', 'index.js'), FAUST_UI_STUB);

    // The pages log every step; keep the test output readable
    console.log = console.warn = console.error = () => {};

    // Before the pages import the faustwasm bundle, whose node classes
    // extend these globals when it is evaluated
    installWebAudio(SAMPLE_RATE);
    const BaseNode = /** @type {any} */ (globalThis.AudioWorkletNode);
    globalThis.AudioWorkletNode = /** @type {any} */ (
        class extends BaseNode {
            constructor(...args) {
                super(...args);
                createdNodes.push(this);
            }
        }
    );

    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: fakeNavigator
    });
    globalThis.window = /** @type {any} */ ({
        ...listenersOf(windowListeners),
        AudioContext: PageAudioContext,
        DeviceMotionEvent: FakeDeviceMotionEvent,
        DeviceOrientationEvent: FakeDeviceOrientationEvent,
        location: { search: '' }
    });
    globalThis.document = fakeDocument;
    /** @type {any} */ (globalThis).name = 'test';
    // The pages fetch their DSP files next to their modules
    /** @type {any} */ (globalThis).fetch = async (url) => {
        const file = fileURLToPath(String(url));
        const type = file.endsWith('.wasm')
            ? 'application/wasm'
            : 'application/json';
        return new Response(fs.readFileSync(file), {
            headers: { 'Content-Type': type }
        });
    };
    setPlatform('ios');

    const url = (file) => pathToFileURL(path.join(pwaDir, file)).href;
    ({ requestPermissions, createKey2MIDI } = await import(
        url('create-node.js')
    ));
    ({ FaustPWA } = await import(url('faust-pwa.js')));

    // The real create(), recorded: the page keeps its FaustPWA to itself
    const realCreate = FaustPWA.prototype.create;
    FaustPWA.prototype.create = async function () {
        await realCreate.call(this);
        created.push(this);
    };
});

after(() => Object.assign(console, originalConsole));

beforeEach(() => {
    Object.assign(sensors, {
        state: 'prompt',
        answer: 'granted',
        requests: [],
        hold: false,
        showing: null
    });
    Object.assign(microphone, { calls: 0, failures: 0, hold: false });
    fakeNavigator.audioSession = undefined;
    fakeNavigator.requestMIDIAccess = undefined;
    fakeDocument.visibilityState = 'visible';
    setPlatform('ios');
});

/** Start a fresh page: its own module, listeners and elements. */
const freshPage = () => {
    windowListeners.clear();
    documentListeners.clear();
    elements.clear();
    fakeNavigator.audioSession = { type: 'auto' };
    loads += 1;
};

/**
 * Load the PWA page and wait until it has started.
 *
 * @returns {Promise<{ pwa: any, listeners: Map<string, Function[]> }>}
 */
const loadPWAPage = async () => {
    freshPage();
    const count = created.length;
    await import(
        `${pathToFileURL(path.join(pwaDir, 'index.js')).href}?load=${loads}`
    );
    for (let i = 0; i < 1000 && created.length === count; i++) await settle();
    assert.ok(created.length > count, 'the PWA page started');
    // index.js adds its listeners once create() has resolved
    await settle();
    return { pwa: created[count], listeners: copyOf(windowListeners) };
};

/** A tap on a PWA page: its touchend listeners, inside the activation. */
const tap = (listeners) =>
    gesture(() => {
        for (const listener of listeners.get('touchend') ?? []) listener({});
    });

/**
 * Load the standalone page and wait until it has started.
 *
 * @returns {Promise<{ context: PageAudioContext, node: any, button: any }>}
 */
const loadStandalonePage = async () => {
    freshPage();
    await import(
        `${pathToFileURL(path.join(standaloneDir, 'index.js')).href}?load=${loads}`
    );
    const context = contexts[contexts.length - 1];
    // Its last step hides the MIDI menu, since there is no Web MIDI here
    for (let i = 0; i < 1000 && elements.get('midi-input')?.hidden !== true; i++)
        await settle();
    assert.equal(elements.get('midi-input')?.hidden, true, 'the standalone page started');
    return {
        context,
        node: createdNodes.find((n) => n.context === context),
        button: fakeDocument.getElementById('button-dsp')
    };
};

/**
 * A FaustPWA on a fake node, as create() leaves it.
 *
 * @param {{ inputs?: number, ports?: number, voices?: number, audioSessionType?: string | null }} [options]
 */
const makePWA = ({ inputs, ports, ...options } = {}) => {
    const pwa = new FaustPWA({
        dspName: 'test',
        audioContext: new PageAudioContext(),
        ...options
    });
    pwa.fFaustNode = makeNode({ inputs, ports });
    pwa.audioContext.calls.length = 0;
    return pwa;
};

/** Whether each request was made inside a user activation. */
const requestedInGesture = () => sensors.requests.map((r) => r.inGesture);

// ---------------------------------------------------------------------------
// requestPermissions (create-node.js)

test('requestPermissions: "not-required" where the browser has no such permission', async () => {
    setPlatform('none');
    assert.equal(await requestPermissions(), 'not-required');
});

test('requestPermissions: both requests are made at once, inside the activation', async () => {
    const answer = gesture(() => requestPermissions());
    // Before anything is awaited: both are made by the call itself
    assert.deepEqual(sensors.requests, [
        { kind: 'motion', inGesture: true },
        { kind: 'orientation', inGesture: true }
    ]);
    assert.equal(await answer, 'granted');
});

test('requestPermissions: a refusal is "denied"', async () => {
    sensors.answer = 'denied';
    assert.equal(await gesture(() => requestPermissions()), 'denied');
});

test('requestPermissions: no answer outside an activation is "prompt", on iOS and on Chrome', async () => {
    // iOS throws NotAllowedError
    assert.equal(await requestPermissions(), 'prompt');
    // Chrome answers "denied": no answer either, since nobody was asked
    setPlatform('chrome');
    assert.equal(await requestPermissions(), 'prompt');
    // ... while a refusal inside an activation is one
    sensors.answer = 'denied';
    assert.equal(await gesture(() => requestPermissions()), 'denied');
});

// ---------------------------------------------------------------------------
// The keyboard (create-node.js)

test('a key releases the pitch it played, after an octave change', () => {
    const sent = [];
    const keyboard = createKey2MIDI((message) => sent.push([...message]), 1);
    keyboard.start();
    key('keydown', 'a'); // note 60
    key('keydown', 'x'); // one up: 'a' now plays 61
    key('keyup', 'x');
    key('keyup', 'a');
    keyboard.stop();
    assert.deepEqual(sent, [
        [0x90, 60, 100],
        [0x80, 60, 100]
    ]);
});

test('stopping the keyboard releases the notes still held', () => {
    const sent = [];
    const keyboard = createKey2MIDI((message) => sent.push([...message]), 3);
    keyboard.start();
    key('keydown', 'a');
    key('keydown', 'x');
    key('keydown', 's'); // 61 + 2
    keyboard.stop();
    // Their keyup will come to no listener
    key('keyup', 'a');
    key('keyup', 's');
    assert.deepEqual(sent, [
        [0x92, 60, 100],
        [0x92, 63, 100],
        [0x82, 60, 100],
        [0x82, 63, 100]
    ]);
});

// ---------------------------------------------------------------------------
// FaustPWA (faust-pwa.js)

test('activateMIDISensors asks for the sensors inside the user activation', async () => {
    const pwa = makePWA();
    gesture(() => pwa.activateMIDISensors());
    assert.deepEqual(requestedInGesture(), [true, true]);
    await settle();
    assert.equal(sensors.state, 'granted');
    assert.equal(pwa.faustNode.sensorsStarted, 1);
    assert.deepEqual(pwa.faustNode.connected, [pwa.audioContext.destination]);
});

test('start() asks for the sensors inside the user activation too', async () => {
    const pwa = makePWA();
    const started = gesture(() => pwa.start());
    assert.deepEqual(requestedInGesture(), [true, true]);
    assert.deepEqual(pwa.audioContext.calls, ['resume']);
    await started;
    assert.equal(sensors.state, 'granted');
});

test('the events of one tap and the later taps share one activation', async () => {
    const pwa = makePWA({ inputs: 1 });
    // touchend then click, dispatched for the same tap
    gesture(() => {
        pwa.activateMIDISensors();
        pwa.activateMIDISensors();
    });
    await settle();
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(sensors.requests.length, 2, 'asked once');
    assert.equal(pwa.faustNode.sensorsStarted, 1);
    assert.equal(microphone.calls, 1);
});

test('a refusal is not asked again on every tap', async () => {
    sensors.answer = 'denied';
    const pwa = makePWA();
    gesture(() => pwa.activateMIDISensors());
    await settle();
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(sensors.requests.length, 2);
});

for (const p of /** @type {const} */ (['ios', 'chrome'])) {
    test(`no answer outside an activation: the next gesture asks again (${p})`, async () => {
        setPlatform(p);
        const pwa = makePWA();
        // From an event that grants no activation, such as the touchend
        // ending a scroll
        pwa.activateMIDISensors();
        await settle();
        assert.deepEqual(requestedInGesture(), [false, false]);
        gesture(() => pwa.activateMIDISensors());
        await settle();
        assert.deepEqual(requestedInGesture(), [false, false, true, true]);
        assert.equal(sensors.state, 'granted');
        assert.equal(pwa.faustNode.sensorsStarted, 1);
    });
}

test('the microphone is opened once, even across a hide and show', async () => {
    const pwa = makePWA({ inputs: 1 });
    gesture(() => pwa.activateMIDISensors());
    await settle();
    pwa.deactivateMIDISensors();
    assert.equal(pwa.faustNode.sensorsStopped, 1);
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(pwa.faustNode.sensorsStarted, 2, 'sensors started again');
    assert.equal(microphone.calls, 1);
});

test('a microphone that failed to open is tried again on the next tap, and only it', async () => {
    microphone.failures = 1;
    const pwa = makePWA({ inputs: 1 });
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 1);
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 2, 'tried again');
    assert.equal(sensors.requests.length, 2, 'the sensors are not asked again');
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 2, 'connected: reused');
});

test('taps while the microphone opens share the opening', async () => {
    microphone.hold = true;
    const pwa = makePWA({ inputs: 1 });
    gesture(() => pwa.activateMIDISensors());
    await settle();
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 1);
    microphone.release();
    await settle();
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 1);
});

test('a ScriptProcessor with no input channel opens no microphone', async () => {
    // One Web Audio input port, as a ScriptProcessorNode always has, and a
    // DSP without inputs
    fakeNavigator.audioSession = { type: 'auto' };
    const pwa = makePWA({ inputs: 0, ports: 1 });
    pwa.setAudioSessionType();
    assert.equal(fakeNavigator.audioSession.type, 'playback');
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 0);
});

test('the click of a tap hidden before the answer opens no microphone in the background', async () => {
    sensors.hold = true;
    const pwa = makePWA({ inputs: 1 });
    // touchend, then click, dispatched for the same tap
    gesture(() => pwa.activateMIDISensors());
    gesture(() => pwa.activateMIDISensors());
    pwa.deactivateMIDISensors();
    sensors.release();
    await settle();
    assert.equal(microphone.calls, 0, 'not while hidden');
    // Shown again: not without a gesture either
    await pwa.reactivateMIDISensors();
    await settle();
    assert.equal(microphone.calls, 0, 'not without a gesture');
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 1);
});

test('a microphone refused is tried again on a gesture after the refusal, not before', async () => {
    microphone.failures = 1;
    const pwa = makePWA({ inputs: 1 });
    // touchend, then click: one attempt for the tap
    gesture(() => pwa.activateMIDISensors());
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 1);
    // Hidden and shown: no gesture, no attempt
    pwa.deactivateMIDISensors();
    await pwa.reactivateMIDISensors();
    await settle();
    assert.equal(microphone.calls, 1);
    gesture(() => pwa.activateMIDISensors());
    await settle();
    assert.equal(microphone.calls, 2);
});

test('a permission answered while the page is hidden waits for it to be shown', async () => {
    sensors.hold = true;
    const pwa = makePWA();
    const keydown = () => windowListeners.get('keydown')?.length ?? 0;
    const listening = keydown();
    gesture(() => pwa.activateMIDISensors());
    assert.deepEqual(requestedInGesture(), [true, true]);
    // Hidden while the prompt is up, answered then
    pwa.deactivateMIDISensors();
    sensors.release();
    await settle();
    assert.equal(pwa.faustNode.sensorsStarted, 0, 'no sensor listener while hidden');
    assert.equal(keydown(), listening, 'no keyboard listener while hidden');
    // Shown again: the answer is kept, not asked again
    await pwa.reactivateMIDISensors();
    await settle();
    assert.equal(sensors.requests.length, 2);
    assert.equal(pwa.faustNode.sensorsStarted, 1);
    assert.equal(keydown(), listening + 1, 'the keyboard listens');
});

test('shown again before the answer comes: the listeners start once it does', async () => {
    sensors.hold = true;
    const pwa = makePWA();
    gesture(() => pwa.activateMIDISensors());
    pwa.deactivateMIDISensors();
    pwa.reactivateMIDISensors();
    sensors.release();
    await settle();
    assert.equal(sensors.requests.length, 2);
    assert.equal(pwa.faustNode.sensorsStarted, 1);
});

test('shown again, the page reuses the answer it has', async () => {
    for (const answer of ['granted', 'denied']) {
        Object.assign(sensors, { state: 'prompt', answer, requests: [] });
        const pwa = makePWA();
        gesture(() => pwa.activateMIDISensors());
        await settle();
        pwa.deactivateMIDISensors();
        await pwa.reactivateMIDISensors();
        await settle();
        assert.equal(sensors.requests.length, 2, answer);
        assert.equal(pwa.faustNode.sensorsStarted, 2, answer);
    }
});

test('reactivateMIDISensors waits for an answer to the permission', async () => {
    const pwa = makePWA();
    await pwa.reactivateMIDISensors();
    assert.equal(sensors.requests.length, 0, 'nothing before any request');

    pwa.activateMIDISensors(); // no activation: no answer
    await settle();
    sensors.requests = [];
    await pwa.reactivateMIDISensors();
    assert.equal(sensors.requests.length, 0, 'nothing after no answer');
});

test('a note still held when the page is hidden is released', async () => {
    // A polyphonic DSP: the PWA stops its keyboard while hidden
    const pwa = makePWA({ voices: 16 });
    gesture(() => pwa.activateMIDISensors());
    await settle();
    key('keydown', 'a');
    assert.deepEqual(pwa.faustNode.midi, [[0x90, 60, 100]]);
    pwa.deactivateMIDISensors();
    key('keyup', 'a'); // released in the background, to no listener
    assert.deepEqual(pwa.faustNode.midi, [
        [0x90, 60, 100],
        [0x80, 60, 100]
    ]);
});

test('a note from a MIDI input still held when the page is hidden is released', async () => {
    /** @type {{ name: string, onmidimessage: ((event: { data: Uint8Array }) => void) | null }} */
    const input = { name: 'keyboard', onmidimessage: null };
    fakeNavigator.requestMIDIAccess = async () => ({
        inputs: new Map([['1', input]])
    });
    const pwa = makePWA({ voices: 16 });
    gesture(() => pwa.activateMIDISensors());
    await settle();
    const play = (...data) => {
        assert.ok(input.onmidimessage, 'connected');
        input.onmidimessage({ data: new Uint8Array(data) });
    };
    play(0x91, 64, 90);
    play(0x91, 67, 90);
    play(0x91, 67, 0); // a note on at velocity 0 is a note off
    play(0x81, 64, 0); // and released...
    play(0x91, 64, 80); // ... and played again
    pwa.deactivateMIDISensors();
    await settle();
    assert.equal(input.onmidimessage, null, 'disconnected');
    assert.deepEqual(pwa.faustNode.midi, [
        [0x91, 64, 90],
        [0x91, 67, 90],
        [0x91, 67, 0],
        [0x81, 64, 0],
        [0x91, 64, 80],
        [0x81, 64, 0]
    ]);
});

test('MIDI access granted after the page was hidden connects no input', async () => {
    const input = { name: 'keyboard', onmidimessage: null };
    let grant = () => {};
    fakeNavigator.requestMIDIAccess = () =>
        new Promise((resolve) => {
            grant = () => resolve({ inputs: new Map([['1', input]]) });
        });
    const pwa = makePWA({ voices: 16 });
    gesture(() => pwa.activateMIDISensors());
    await settle();
    pwa.deactivateMIDISensors();
    grant();
    await settle();
    assert.equal(input.onmidimessage, null);
});

test('resumeAudioContext resumes from "suspended" and from "interrupted", at once', () => {
    for (const state of ['suspended', 'interrupted']) {
        const pwa = makePWA();
        pwa.audioContext.state = state;
        pwa.resumeAudioContext();
        assert.deepEqual(pwa.audioContext.calls, ['resume'], state);
    }
    for (const state of ['running', 'closed']) {
        const pwa = makePWA();
        pwa.audioContext.state = state;
        pwa.resumeAudioContext();
        assert.deepEqual(pwa.audioContext.calls, [], state);
    }
});

test('suspendAudioContext suspends from "running" and from "interrupted"', async () => {
    for (const state of ['running', 'interrupted']) {
        const pwa = makePWA();
        pwa.audioContext.state = state;
        await pwa.suspendAudioContext();
        assert.deepEqual(pwa.audioContext.calls, ['suspend'], state);
    }
});

test('setAudioSessionType keeps the sound on an iPhone set to silent', () => {
    fakeNavigator.audioSession = { type: 'auto' };
    makePWA().setAudioSessionType();
    assert.equal(fakeNavigator.audioSession.type, 'playback');

    fakeNavigator.audioSession = { type: 'auto' };
    makePWA({ inputs: 1 }).setAudioSessionType();
    assert.equal(fakeNavigator.audioSession.type, 'play-and-record');

    fakeNavigator.audioSession = { type: 'auto' };
    makePWA({ audioSessionType: 'ambient' }).setAudioSessionType();
    assert.equal(fakeNavigator.audioSession.type, 'ambient');

    fakeNavigator.audioSession = { type: 'auto' };
    makePWA({ audioSessionType: null }).setAudioSessionType();
    assert.equal(fakeNavigator.audioSession.type, 'auto');

    // Other browsers have no navigator.audioSession
    fakeNavigator.audioSession = undefined;
    makePWA().setAudioSessionType();
});

// ---------------------------------------------------------------------------
// The PWA page (index.js, from index-pwa.js), started for real

test('the PWA page listens only to events that grant a user activation', async () => {
    const { listeners } = await loadPWAPage();
    assert.deepEqual([...listeners.keys()].sort(), ['click', 'keydown', 'touchend']);
});

test('the PWA page starts, and a tap brings the sound and the accelerometer to the DSP', async () => {
    const { pwa, listeners } = await loadPWAPage();
    assert.equal(fakeNavigator.audioSession.type, 'playback', 'set by create()');
    pwa.audioContext.calls.length = 0;
    tap(listeners);
    assert.deepEqual(pwa.audioContext.calls, ['resume']);
    assert.deepEqual(requestedInGesture(), [true, true]);
    await settle();
    tilt(5);
    near(heardFreq(pwa.faustNode), FREQ_AT_X5);
});

test('the PWA page suspends when hidden and comes back when shown', async () => {
    const { pwa, listeners } = await loadPWAPage();
    tap(listeners);
    await settle();
    const context = pwa.audioContext;
    context.calls.length = 0;
    const motionListeners = () => windowListeners.get('devicemotion')?.length ?? 0;
    assert.equal(motionListeners(), 1);

    await visibility('hidden');
    assert.deepEqual(context.calls, ['suspend']);
    assert.equal(motionListeners(), 0, 'sensors stopped');

    await visibility('visible');
    assert.deepEqual(context.calls, ['suspend', 'resume']);
    assert.equal(motionListeners(), 1, 'sensors back');
    assert.equal(sensors.requests.length, 2, 'the answer is reused');
    tilt(-5);
    near(heardFreq(pwa.faustNode), 320);
});

// ---------------------------------------------------------------------------
// The standalone page (index.js, -standalone), started for real

test('the standalone button resumes and activates the sensors inside the click', async () => {
    const { context, node, button } = await loadStandalonePage();
    context.calls.length = 0;
    const clicked = gesture(() => button.onclick());
    assert.deepEqual(requestedInGesture(), [true, true]);
    assert.deepEqual(context.calls, ['resume']);
    assert.equal(fakeNavigator.audioSession.type, 'playback');
    assert.equal(button.textContent, 'Running');
    await clicked;
    tilt(5);
    near(heardFreq(node), FREQ_AT_X5);
});

test('the standalone button resumes from "interrupted" and suspends when running', async () => {
    const { context, button } = await loadStandalonePage();
    context.calls.length = 0;
    context.state = 'interrupted';
    await gesture(() => button.onclick());
    assert.deepEqual(context.calls, ['resume']);

    await gesture(() => button.onclick());
    assert.deepEqual(context.calls, ['resume', 'suspend']);
    assert.equal(button.textContent, 'Suspended');
});
