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
 * the page imports them, against fakes of the browser. The sensor permission
 * is modelled the way the browsers keep it: asked once, then remembered, and
 * refused outside a user activation. `gesture()` stands for the event
 * dispatch of a tap: whatever runs synchronously inside it runs inside the
 * activation, and nothing else does. As in `pwa-service-worker.test.mjs`,
 * `navigator` is redefined rather than assigned: Node 22 owns it as a
 * getter-only accessor.
 */
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { outDir, runCliOk } from './runner.mjs';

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
 * with whether it was made inside a user activation.
 *
 * @type {{ state: string, answer: string, requests: { kind: string, inGesture: boolean }[] }}
 */
const sensors = { state: 'prompt', answer: 'granted', requests: [] };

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
    sensors.state = sensors.answer;
    return Promise.resolve(sensors.state);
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

/** An AudioContext that records what is asked of it. */
class FakeAudioContext {
    constructor() {
        /** @type {string} */
        this.state = 'suspended';
        this.destination = {};
        this.currentTime = 0;
        this.sampleRate = 48000;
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

/**
 * A Faust node reduced to what the pages call.
 *
 * @param {number} inputs
 */
const makeNode = (inputs = 0) => ({
    numberOfInputs: inputs,
    /** @type {any[]} */
    connected: [],
    sensorsStarted: 0,
    sensorsStopped: 0,
    connect(destination) {
        this.connected.push(destination);
    },
    startSensors() {
        this.sensorsStarted += 1;
    },
    stopSensors() {
        this.sensorsStopped += 1;
    },
    midiMessage() {},
    getMidiChannel() {
        return 0;
    },
    stop() {}
});

/** How many times the microphone was opened. */
let microphoneOpened = 0;

/** @type {any} */
const fakeNavigator = {
    userActivation: undefined,
    audioSession: undefined,
    mediaDevices: {
        getUserMedia: async () => {
            microphoneOpened += 1;
            return {};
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

/** Elements by id, created on demand, the same object for the same id. */
const elements = new Map();

/** @type {any} */
const fakeDocument = {
    ...listenersOf(documentListeners),
    readyState: 'complete',
    visibilityState: 'visible',
    title: '',
    getElementById(id) {
        if (!elements.has(id)) {
            elements.set(id, {
                id,
                style: {},
                hidden: false,
                disabled: false,
                textContent: '',
                onclick: null,
                appendChild() {}
            });
        }
        return elements.get(id);
    }
};

/** URLs fetched; the fetch never answers, which parks the page's loading. */
const fetched = [];

// ---------------------------------------------------------------------------
// The generated files

/** `create-node.js` and `faust-pwa.js` of the PWA, and its page's FaustPWA. */
let requestPermissions;
let FaustPWA;
let pagePWA;

/** Listeners `index.js` of the PWA added to the window, by type. */
let pageListeners;

/** The standalone page's button and AudioContext. */
let standaloneButton;
let standaloneContext;

const originalConsole = { ...console };

before(async () => {
    const pwaDir = outDir('pwa-activation');
    runCliOk('faust2wasm', ['test/mono.dsp', pwaDir, '-pwa']);
    const standaloneDir = outDir('pwa-activation-standalone');
    runCliOk('faust2wasm', ['test/mono.dsp', standaloneDir, '-standalone']);

    // The pages log every step; keep the test output readable
    console.log = console.warn = console.error = () => {};

    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: fakeNavigator
    });
    globalThis.window = /** @type {any} */ ({
        ...listenersOf(windowListeners),
        AudioContext: FakeAudioContext,
        DeviceMotionEvent: FakeDeviceMotionEvent,
        DeviceOrientationEvent: FakeDeviceOrientationEvent,
        location: { search: '' }
    });
    globalThis.document = fakeDocument;
    /** @type {any} */ (globalThis).name = 'test';
    /** @type {any} */ (globalThis).fetch = (url) => {
        fetched.push(url);
        return new Promise(() => {});
    };
    setPlatform('ios');

    const url = (dir, file) => pathToFileURL(path.join(dir, file)).href;
    ({ requestPermissions } = await import(url(pwaDir, 'create-node.js')));
    ({ FaustPWA } = await import(url(pwaDir, 'faust-pwa.js')));

    // The PWA page, with a node given instead of compiled: the module is the
    // one index.js imports, so the page gets this create()
    FaustPWA.prototype.create = async function () {
        this.fFaustNode = makeNode(0);
        pagePWA = this;
    };
    windowListeners.clear();
    await import(url(pwaDir, 'index.js'));
    for (let i = 0; i < 100 && !pagePWA; i++) await settle();
    assert.ok(pagePWA, 'the PWA page created its FaustPWA');
    await settle();
    pageListeners = new Map(
        [...windowListeners].map(([type, list]) => [type, [...list]])
    );

    // The standalone page: its loading stops at the first fetch, once
    // requestPermissions is in hand
    await import(url(standaloneDir, 'index.js'));
    standaloneContext = contexts[contexts.length - 1];
    standaloneButton = fakeDocument.getElementById('button-dsp');
    for (let i = 0; i < 500 && fetched.length === 0; i++) await settle();
    assert.ok(fetched.length > 0, 'the standalone page got to its fetch');
});

after(() => Object.assign(console, originalConsole));

beforeEach(() => {
    sensors.state = 'prompt';
    sensors.answer = 'granted';
    sensors.requests = [];
    microphoneOpened = 0;
    fakeNavigator.audioSession = undefined;
    setPlatform('ios');
});

/**
 * A FaustPWA on a fake context and node, as create() leaves it.
 *
 * @param {{ inputs?: number, audioSessionType?: string | null }} [options]
 */
const makePWA = ({ inputs = 0, ...options } = {}) => {
    const pwa = new FaustPWA({
        dspName: 'test',
        audioContext: new FakeAudioContext(),
        ...options
    });
    pwa.fFaustNode = makeNode(inputs);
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
    assert.equal(microphoneOpened, 1);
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
    assert.equal(microphoneOpened, 1);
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

    gesture(() => pwa.activateMIDISensors());
    await settle();
    pwa.deactivateMIDISensors();
    // Without a gesture, answered from the remembered decision
    await pwa.reactivateMIDISensors();
    await settle();
    assert.equal(pwa.faustNode.sensorsStarted, 2);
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
// The PWA page (index.js, from index-pwa.js)

test('the PWA page listens only to events that grant a user activation', () => {
    assert.deepEqual(
        [...pageListeners.keys()].sort(),
        ['click', 'keydown', 'touchend']
    );
});

test('a tap on the PWA page resumes audio and asks for the sensors inside it', async () => {
    gesture(() => {
        for (const listener of pageListeners.get('touchend')) listener({});
    });
    assert.ok(pagePWA.audioContext.calls.includes('resume'));
    assert.deepEqual(requestedInGesture(), [true, true]);
    await settle();
    assert.equal(pagePWA.faustNode.sensorsStarted, 1);
});

test('the PWA page suspends when hidden and comes back when shown', async () => {
    const visibility = async (state) => {
        fakeDocument.visibilityState = state;
        for (const listener of documentListeners.get('visibilitychange') ?? [])
            listener({});
        await settle();
    };
    // The permission was answered in the previous test
    sensors.state = 'granted';
    const context = pagePWA.audioContext;
    const node = pagePWA.faustNode;
    context.calls.length = 0;
    const started = node.sensorsStarted;

    await visibility('hidden');
    assert.deepEqual(context.calls, ['suspend']);
    assert.equal(node.sensorsStopped, 1);

    await visibility('visible');
    assert.deepEqual(context.calls, ['suspend', 'resume']);
    assert.equal(node.sensorsStarted, started + 1);
});

// ---------------------------------------------------------------------------
// The standalone page (index.js, -standalone)

test('the standalone button asks for the sensors and resumes inside the click', async () => {
    fakeNavigator.audioSession = { type: 'auto' };
    standaloneContext.calls.length = 0;
    standaloneContext.state = 'suspended';
    const clicked = gesture(() => standaloneButton.onclick());
    assert.deepEqual(requestedInGesture(), [true, true]);
    assert.deepEqual(standaloneContext.calls, ['resume']);
    assert.equal(fakeNavigator.audioSession.type, 'playback');
    assert.equal(standaloneButton.textContent, 'Running');
    await clicked;
    assert.equal(sensors.state, 'granted');
});

test('the standalone button resumes from "interrupted" and suspends when running', async () => {
    standaloneContext.calls.length = 0;
    standaloneContext.state = 'interrupted';
    await gesture(() => standaloneButton.onclick());
    assert.deepEqual(standaloneContext.calls, ['resume']);

    await gesture(() => standaloneButton.onclick());
    assert.deepEqual(standaloneContext.calls, ['resume', 'suspend']);
    assert.equal(standaloneButton.textContent, 'Suspended');
});
