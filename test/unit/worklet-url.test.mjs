/**
 * `createNode` with `workletURL`: the AudioWorklet node runs in the shared
 * processor module, `dist/worklet/faust-processor.js`, rather than in a
 * processor generated for its program and loaded from a `blob:` URL.
 *
 * `web-audio.mjs` loads a `file:` URL given to `addModule` from disk, which
 * stands for the file an application serves. What is checked:
 *
 * - the node carries the sound: mono and polyphonic (with an effect), the
 *   controls and notes on their frame, sample for sample against the offline
 *   processor, though the shared processors have no AudioParam;
 * - one `addModule` per context, whatever the programs, and no `blob:`;
 * - the node's own answers without AudioParams: `getParamValue`, and the
 *   negative `time` that `setParamValue` refuses;
 * - the positional form, and the options form without `workletURL`, keep
 *   the generated processor;
 * - `createFFTNode` with `workletURL`: the application's module
 *   (`test/browser/fft-worklet.js`) imports `dist/worklet/faust-fft-processor.js`
 *   and registers it with its FFT (`test/browser/fft-utils.js`); the node
 *   renders what the `blob:` node renders with the same FFT, and the FFT runs;
 * - `createFaustNode` with `workletURL` and the caller's `compiler`: the mono
 *   or polyphonic node it picks from `[nvoices:N]` runs in the shared module.
 *
 * The same in a browser, under a Content Security Policy without `blob:`, is
 * `npm run test-browser` (test/browser/no-blob.mjs).
 */
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    BLOCK,
    FakeAudioContext,
    installWebAudio,
    renderNode,
    resetClock
} from './web-audio.mjs';

const ROOT = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..'
);
const SAMPLE_RATE = 48000;
const FRAMES = BLOCK * 24;
const VOICES = 4;

/** The shared module, as a page would give its URL. */
const WORKLET_URL = pathToFileURL(
    path.join(ROOT, 'dist', 'worklet', 'faust-processor.js')
).href;

/** The application's FFT module, which registers the shared FFT processor. */
const FFT_WORKLET_URL = pathToFileURL(
    path.join(ROOT, 'test', 'browser', 'fft-worklet.js')
).href;

// Before the bundle is imported: the node classes read these globals as they
// are defined
installWebAudio(SAMPLE_RATE);

const {
    instantiateFaustModuleFromFile,
    LibFaust,
    FaustCompiler,
    FaustDspGenerator,
    FaustMonoDspGenerator,
    FaustPolyDspGenerator
} = await import('../../dist/esm/index.js');

/** One input, two outputs, two controls. */
const FILTER = `import("stdfaust.lib");
process = _ * hslider("gain", 0.5, 0, 1, 0.01)
    <: _, fi.lowpass(2, hslider("cutoff", 1000, 50, 5000, 1));`;

/** An instrument and an effect with a control of its own. */
const INSTRUMENT = `import("stdfaust.lib");
process = os.osc(hslider("freq", 440, 20, 3000, 1))
        * hslider("gain", 0.5, 0, 1, 0.01)
        * (button("gate") : en.adsr(0.01, 0.1, 0.9, 0.2));
effect = _ * hslider("volume", 0.8, 0, 1, 0.01);`;

/**
 * A spectral program: three inputs per channel (real, imaginary, bin), two
 * outputs (real, imaginary). It passes the bins below `cut`, times `gain`.
 */
const SPECTRAL = `process(r, i, b) = r * m, i * m
with { m = hslider("gain", 1, 0, 1, 0.01) * (b < nentry("cut", 1000, 0, 1000, 1)); };`;

/** The FFT of `test/browser/fft-utils.js`, the same on both routes. */
const { default: FFTUtils } = await import('../browser/fft-utils.js');

/** @type {any} */ let compiler;

before(async () => {
    compiler = new FaustCompiler(
        new LibFaust(
            await instantiateFaustModuleFromFile(
                path.join(ROOT, 'libfaust-wasm', 'libfaust-wasm.js')
            )
        )
    );
});

beforeEach(resetClock);

/** `URL.createObjectURL` calls, to see that the shared path makes none. */
/** @type {string[]} */ let blobs = [];
const createObjectURL = URL.createObjectURL;
beforeEach(() => {
    blobs = [];
    URL.createObjectURL = (/** @type {Blob} */ blob) => {
        const url = createObjectURL(blob);
        blobs.push(url);
        return url;
    };
});
afterEach(() => {
    URL.createObjectURL = createObjectURL;
});

/** @returns {any} a context with the members `createNode` uses */
const audioContext = () => new FakeAudioContext(SAMPLE_RATE);

/** @param {string} name */
const monoGenerator = async (name, code = FILTER) => {
    const generator = new FaustMonoDspGenerator();
    await generator.compile(compiler, name, code, '-ftz 2');
    assert.ok(generator.factory, `${name} has to have compiled`);
    return generator;
};

/** @param {string} name */
const polyGenerator = async (name) => {
    const generator = new FaustPolyDspGenerator();
    await generator.compile(compiler, name, INSTRUMENT, '-ftz 2');
    assert.ok(generator.voiceFactory, `${name} voices have to have compiled`);
    assert.ok(generator.effectFactory, `${name} has to have its effect`);
    return generator;
};

/**
 * The path of a control, from the end of it.
 *
 * @param {{ getParams(): string[] }} dsp
 * @param {string} label
 */
const pathOf = (dsp, label) => {
    const found = dsp.getParams().find((p) => p.endsWith(`/${label}`));
    assert.ok(found, `a control ${label}`);
    return found;
};

/** A ramp-and-sine input, deterministic and never zero for long. */
const inputSignal = (/** @type {number} */ length) =>
    Float32Array.from({ length }, (_, i) => Math.sin(i * 0.05) * 0.4);

/**
 * Assert two renders match sample for sample, and are not silence.
 *
 * @param {ArrayLike<number>[]} a
 * @param {ArrayLike<number>[]} b
 * @param {string} what
 */
const assertSame = (a, b, what) => {
    assert.equal(a.length, b.length, `${what}: channel count`);
    for (let channel = 0; channel < a.length; channel += 1) {
        assert.ok(
            Array.prototype.some.call(a[channel], (x) => x !== 0),
            `${what}: channel ${channel} is silent`
        );
        for (let i = 0; i < a[channel].length; i += 1) {
            if (a[channel][i] !== b[channel][i]) {
                assert.fail(
                    `${what}: channel ${channel} frame ${i}, ` +
                        `${a[channel][i]} vs ${b[channel][i]}`
                );
            }
        }
    }
};

test('a mono node of the shared module renders what the offline processor renders', async () => {
    const generator = await monoGenerator('shared_filter');
    const context = audioContext();
    const node = await generator.createNode(context, {
        workletURL: WORKLET_URL
    });
    assert.ok(node);
    assert.equal(node.parameters.size, 0, 'no AudioParam');
    assert.deepEqual(context.audioWorklet.added, [WORKLET_URL]);
    assert.deepEqual(blobs, [], 'no blob: URL');

    // Off the block boundaries, so a control landing a block early or late
    // shows
    const gain = pathOf(node, 'gain');
    const cutoff = pathOf(node, 'cutoff');
    const events = [
        { frame: 300, path: gain, value: 0.25 },
        { frame: 1000, path: cutoff, value: 3000 },
        { frame: 1777, path: gain, value: 0.9 }
    ];
    for (const { frame, path: p, value } of events)
        node.setParamValue(p, value, frame / SAMPLE_RATE);
    const input = inputSignal(FRAMES);
    const rendered = renderNode(node, FRAMES, [input]);

    const offline = await generator.createOfflineProcessor(SAMPLE_RATE, BLOCK);
    assert.ok(offline);
    assertSame(
        rendered,
        offline.render([input], FRAMES, { events }),
        'shared mono node'
    );
});

test('a poly node of the shared module renders what the offline processor renders, effect included', async () => {
    const generator = await polyGenerator('shared_poly');
    const context = audioContext();
    const node = await generator.createNode(context, {
        voices: VOICES,
        workletURL: new URL(WORKLET_URL)
    });
    assert.ok(node);
    assert.equal(node.parameters.size, 0, 'no AudioParam');
    assert.deepEqual(blobs, [], 'no blob: URL');

    const offline = await generator.createOfflineProcessor(
        SAMPLE_RATE,
        BLOCK,
        VOICES
    );
    assert.ok(offline);
    const volume = pathOf(node, 'volume');
    /** @type {[number, (dsp: any) => void][]} */
    const schedule = [
        [200, (dsp) => dsp.keyOn(0, 60, 100)],
        [700, (dsp) => dsp.keyOn(0, 67, 80)],
        [1000, (dsp) => dsp.setParamValue(volume, 0.5)],
        [1500, (dsp) => dsp.keyOff(0, 60, 0)]
    ];
    // The node's methods take a time, the offline processor's an event
    node.keyOn(0, 60, 100, 200 / SAMPLE_RATE);
    node.keyOn(0, 67, 80, 700 / SAMPLE_RATE);
    node.setParamValue(volume, 0.5, 1000 / SAMPLE_RATE);
    node.keyOff(0, 60, 0, 1500 / SAMPLE_RATE);
    const rendered = renderNode(node, FRAMES);

    assertSame(
        rendered,
        offline.render([], FRAMES, {
            events: schedule.map(([frame, apply]) => ({
                frame,
                apply: () => apply(offline)
            }))
        }),
        'shared poly node'
    );
    assert.ok(node.getNumActiveVoices() > 0, 'a voice still sounds');
});

test('the module is added once per context, for every program and kind of node', async () => {
    const first = await monoGenerator('shared_one');
    const second = await monoGenerator(
        'shared_two',
        'import("stdfaust.lib"); process = os.osc(220);'
    );
    const poly = await polyGenerator('shared_three');
    const context = audioContext();
    // At the same time: the second must wait for the first addModule, not
    // start its own
    await Promise.all([
        first.createNode(context, { workletURL: WORKLET_URL }),
        second.createNode(context, { workletURL: WORKLET_URL }),
        poly.createNode(context, { voices: 2, workletURL: WORKLET_URL })
    ]);
    await first.createNode(context, { workletURL: WORKLET_URL });
    assert.deepEqual(context.audioWorklet.added, [WORKLET_URL]);

    const other = audioContext();
    await second.createNode(other, { workletURL: WORKLET_URL });
    assert.deepEqual(other.audioWorklet.added, [WORKLET_URL]);
    assert.deepEqual(blobs, []);
});

test('a node of the shared module answers getParamValue itself, and refuses a negative time', async () => {
    const generator = await monoGenerator('shared_params');
    const node = await generator.createNode(audioContext(), {
        workletURL: WORKLET_URL
    });
    assert.ok(node);
    const gain = pathOf(node, 'gain');
    const cutoff = pathOf(node, 'cutoff');
    // The init values, as an AudioParam would start from
    assert.equal(node.getParamValue(gain), 0.5);
    assert.equal(node.getParamValue(cutoff), 1000);
    node.setParamValue(gain, 0.75);
    node.setParamValue('cutoff', 2000, 1);
    assert.equal(node.getParamValue(gain), 0.75);
    assert.equal(node.getParamValue(cutoff), 2000, 'by its short name too');

    /** @type {any[]} */
    const sent = [];
    const post = node.port.postMessage.bind(node.port);
    node.port.postMessage = (/** @type {any} */ message) => {
        sent.push(message);
        post(message);
    };
    assert.throws(() => node.setParamValue(gain, 0.1, -1), RangeError);
    assert.throws(() => node.setParamValue(gain, 0.1, NaN), RangeError);
    assert.deepEqual(sent, [], 'nothing sent');
    assert.equal(node.getParamValue(gain), 0.75, 'nothing kept');
});

test('without workletURL, the node keeps its generated processor', async () => {
    const generator = await monoGenerator('generated_filter');
    const context = audioContext();
    const positional = await generator.createNode(context);
    assert.ok(positional);
    const fromOptions = await generator.createNode(audioContext(), {
        processorName: 'generated_filter_options'
    });
    assert.ok(fromOptions);
    for (const node of [positional, fromOptions]) {
        assert.equal(node.parameters.size, 2, 'one AudioParam per control');
    }
    assert.equal(blobs.length, 2, 'each loaded from a blob: URL');
    assert.ok(context.audioWorklet.added[0].startsWith('blob:'));

    // A ScriptProcessorNode has no worklet module to load
    const sp = await generator.createNode(context, {
        sp: true,
        bufferSize: BLOCK,
        workletURL: WORKLET_URL
    });
    assert.ok(sp);
    assert.equal(context.audioWorklet.added.length, 1);
});

test('a module that does not load fails with its URL, and can be tried again', async () => {
    const generator = await monoGenerator('shared_missing');
    const context = audioContext();
    const missing = pathToFileURL(
        path.join(ROOT, 'dist', 'worklet', 'missing.js')
    ).href;
    await assert.rejects(
        generator.createNode(context, { workletURL: missing }),
        (/** @type {Error} */ error) =>
            error.message.includes(missing) &&
            error.message.includes('did not load')
    );
    // The failure is not remembered for the context
    await assert.rejects(
        generator.createNode(context, { workletURL: missing }),
        /did not load/
    );
    assert.deepEqual(context.audioWorklet.added, [missing, missing]);
    const node = await generator.createNode(context, {
        workletURL: WORKLET_URL
    });
    assert.ok(node);
});

// ---------------------------------------------------------------- FFT nodes

/** 64-point frames, hop 16, periodic Hann: the input comes back 48 frames late */
const FFT_OPTIONS = { fftSize: 64, fftOverlap: 4, defaultWindowFunction: 0 };
const FFT_LATENCY = 48;

/** Two sines, on bins 3 and 20 of a 64-point frame. */
const binSines = (/** @type {number} */ length) =>
    Float32Array.from(
        { length },
        (_, n) =>
            0.5 * Math.sin((2 * Math.PI * 3 * n) / 64) +
            0.3 * Math.sin((2 * Math.PI * 20 * n) / 64)
    );

/**
 * Render an FFT node: one output channel per real and imaginary pair.
 *
 * Its processor obtains the FFT asynchronously (`getFFT`), and is silent until
 * then: a turn of the event loop first, as a browser gives it before rendering.
 *
 * @param {any} node
 * @param {Float32Array} input
 */
const renderFFT = async (node, input) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return renderNode(node, input.length, [input], 1);
};

/**
 * The cut at frame 1280 and the gain at 2560, both on a block: the `blob:`
 * node also has them as AudioParams, which agree with the message there.
 *
 * @param {any} node
 */
const scheduleFFT = (node) => {
    node.setParamValue(pathOf(node, 'cut'), 10, 1280 / SAMPLE_RATE);
    node.setParamValue(pathOf(node, 'gain'), 0.5, 2560 / SAMPLE_RATE);
};

test('an FFT node of the application module renders what the blob: one renders', async () => {
    const generator = await monoGenerator('fft_same', SPECTRAL);
    const input = binSines(FRAMES);

    const fromBlob = await generator.createFFTNode(
        audioContext(),
        FFTUtils,
        'fft_same',
        undefined, // the compiled factory
        FFT_OPTIONS
    );
    assert.ok(fromBlob);
    assert.equal(blobs.length, 1, 'the positional form loads from a blob:');
    scheduleFFT(fromBlob);
    const expected = await renderFFT(fromBlob, input);

    resetClock();
    const context = audioContext();
    const node = await generator.createFFTNode(context, {
        workletURL: FFT_WORKLET_URL,
        fftOptions: FFT_OPTIONS
    });
    assert.ok(node);
    assert.equal(blobs.length, 1, 'no blob: for the shared one');
    assert.deepEqual(context.audioWorklet.added, [FFT_WORKLET_URL]);
    // The program's controls are messages; the four FFT ones stay AudioParams,
    // started at the node's options
    assert.deepEqual([...node.parameters.keys()].sort(), [
        'fftOverlap',
        'fftSize',
        'noIFFT',
        'windowFunction'
    ]);
    assert.equal(node.parameters.get('fftSize')?.value, 64);
    assert.equal(node.parameters.get('fftOverlap')?.value, 4);
    assert.equal(node.parameters.get('windowFunction')?.value, 1);
    scheduleFFT(node);
    assertSame(await renderFFT(node, input), expected, 'shared FFT node');
});

test('the FFT node of the application module runs the FFT and the program', async () => {
    const generator = await monoGenerator('fft_runs', SPECTRAL);
    const input = binSines(FRAMES);
    const node = await generator.createFFTNode(audioContext(), {
        workletURL: FFT_WORKLET_URL,
        fftOptions: FFT_OPTIONS
    });
    assert.ok(node);
    assert.equal(node.getParamValue(pathOf(node, 'cut')), 1000);
    scheduleFFT(node);
    assert.equal(node.getParamValue(pathOf(node, 'gain')), 0.5);
    const [output] = await renderFFT(node, input);

    /**
     * How far `output` strays from `expected(n)`, from frame `from` to `to`.
     *
     * @param {number} from
     * @param {number} to
     * @param {(n: number) => number} expected
     */
    const error = (from, to, expected) => {
        let worst = 0;
        for (let n = from; n < to; n += 1)
            worst = Math.max(worst, Math.abs(output[n] - expected(n)));
        return worst;
    };
    const low = (/** @type {number} */ n) =>
        0.5 * Math.sin((2 * Math.PI * 3 * (n - FFT_LATENCY)) / 64);
    // Once the frames fill: every bin passes, so the input comes back
    assert.ok(error(256, 1280, (n) => input[n - FFT_LATENCY]) < 1e-6);
    // The cut takes the bin-20 sine away, once the frames before it are out
    const settled = 64 + FFT_LATENCY;
    assert.ok(error(1280 + settled, 2560, low) < 1e-6);
    // Then the gain halves what is left
    assert.ok(error(2560 + settled, FRAMES, (n) => low(n) / 2) < 1e-6);
});

test('the FFT module is added once per context, apart from the mono one', async () => {
    const one = await monoGenerator('fft_one', SPECTRAL);
    const two = await monoGenerator(
        'fft_two',
        'process(r, i, b) = r * 0.5, i * 0.5;'
    );
    const mono = await monoGenerator('fft_mono');
    const context = audioContext();
    const nodes = await Promise.all([
        one.createFFTNode(context, { workletURL: FFT_WORKLET_URL }),
        two.createFFTNode(context, { workletURL: FFT_WORKLET_URL }),
        mono.createNode(context, { workletURL: WORKLET_URL })
    ]);
    nodes.forEach((node) => assert.ok(node));
    assert.deepEqual(context.audioWorklet.added, [
        FFT_WORKLET_URL,
        WORKLET_URL
    ]);
    assert.equal(blobs.length, 0);
});

test('the FFT options form needs an FFT, and the name the module registered', async () => {
    const generator = await monoGenerator('fft_options', SPECTRAL);
    const context = audioContext();
    await assert.rejects(
        generator.createFFTNode(context, { fftOptions: FFT_OPTIONS }),
        (/** @type {Error} */ error) =>
            error instanceof TypeError && /needs fftUtils/.test(error.message)
    );
    // The module registered the default name, not this one
    await assert.rejects(
        generator.createFFTNode(context, {
            workletURL: FFT_WORKLET_URL,
            processorName: 'elsewhere'
        }),
        (/** @type {Error} */ error) =>
            error.message.includes('"elsewhere" did not register') &&
            error.message.includes('registerFaustFFTProcessor')
    );
    assert.equal(blobs.length, 0);
    // Registered under that name, by a module that called it with the name
    const { registerFaustFFTProcessor } =
        await import('../../dist/worklet/faust-fft-processor.js');
    registerFaustFFTProcessor(FFTUtils, 'elsewhere');
    assert.ok(
        await generator.createFFTNode(context, {
            workletURL: FFT_WORKLET_URL,
            processorName: 'elsewhere'
        })
    );
    // Without workletURL, the options form is the positional one
    const node = await generator.createFFTNode(context, {
        fftUtils: FFTUtils,
        fftOptions: FFT_OPTIONS
    });
    assert.ok(node);
    assert.equal(blobs.length, 1);
    assert.equal(node.parameters.size, 6, 'its controls are AudioParams');
});

// ------------------------------------------------------------ createFaustNode

test('createFaustNode with workletURL and a compiler: a mono node of the shared module', async () => {
    const context = audioContext();
    // An AudioWorklet node, though the declared type is any kind's interface
    const node = /** @type {any} */ (
        await new FaustDspGenerator().createFaustNode(context, {
            name: 'cfn_mono',
            code: FILTER,
            compiler,
            workletURL: WORKLET_URL
        })
    );
    assert.ok(node);
    assert.equal(node.parameters.size, 0, 'no AudioParam');
    assert.deepEqual(context.audioWorklet.added, [WORKLET_URL]);
    assert.deepEqual(blobs, [], 'no blob: URL');

    const gain = pathOf(node, 'gain');
    const events = [
        { frame: 300, path: gain, value: 0.25 },
        { frame: 1777, path: gain, value: 0.9 }
    ];
    for (const { frame, path: p, value } of events)
        node.setParamValue(p, value, frame / SAMPLE_RATE);
    const input = inputSignal(FRAMES);
    const rendered = renderNode(node, FRAMES, [input]);

    const generator = await monoGenerator('cfn_mono');
    const offline = await generator.createOfflineProcessor(SAMPLE_RATE, BLOCK);
    assert.ok(offline);
    assertSame(
        rendered,
        offline.render([input], FRAMES, { events }),
        'createFaustNode mono node'
    );
});

test('createFaustNode with workletURL picks the poly processor for [nvoices:N]', async () => {
    const code = `declare options "[nvoices:${VOICES}]";\n${INSTRUMENT}`;
    const context = audioContext();
    const node = /** @type {any} */ (
        await new FaustDspGenerator().createFaustNode(context, {
            name: 'cfn_poly',
            code,
            compiler,
            workletURL: WORKLET_URL
        })
    );
    assert.ok(node);
    assert.equal(typeof node.keyOn, 'function', 'a polyphonic node');
    assert.equal(node.parameters.size, 0, 'no AudioParam');
    assert.deepEqual(context.audioWorklet.added, [WORKLET_URL]);
    assert.deepEqual(blobs, [], 'no blob: URL');

    node.keyOn(0, 60, 100, 200 / SAMPLE_RATE);
    node.keyOn(0, 67, 80, 700 / SAMPLE_RATE);
    node.keyOff(0, 60, 0, 1500 / SAMPLE_RATE);
    const rendered = renderNode(node, FRAMES);

    const generator = new FaustPolyDspGenerator();
    await generator.compile(compiler, 'cfn_poly', code, '-ftz 2');
    const offline = await generator.createOfflineProcessor(
        SAMPLE_RATE,
        BLOCK,
        VOICES
    );
    assert.ok(offline);
    assertSame(
        rendered,
        offline.render([], FRAMES, {
            events: [
                { frame: 200, apply: () => offline.keyOn(0, 60, 100) },
                { frame: 700, apply: () => offline.keyOn(0, 67, 80) },
                { frame: 1500, apply: () => offline.keyOff(0, 60, 0) }
            ]
        }),
        'createFaustNode poly node'
    );
});

test('createFaustNode without workletURL keeps the blob: module, and sp none', async () => {
    const context = audioContext();
    const generator = new FaustDspGenerator();
    const node = /** @type {any} */ (
        await generator.createFaustNode(context, {
            name: 'cfn_blob',
            code: FILTER,
            compiler
        })
    );
    assert.ok(node);
    assert.equal(node.parameters.size, 2, 'one AudioParam per control');
    assert.equal(blobs.length, 1);
    const sp = await generator.createFaustNode(context, {
        name: 'cfn_sp',
        code: FILTER,
        compiler,
        sp: true,
        bufferSize: BLOCK,
        workletURL: WORKLET_URL
    });
    assert.ok(sp);
    assert.equal(context.audioWorklet.added.length, 1, 'no module for sp');
});
