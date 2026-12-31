/**
 * The timed offline render: `render(inputs, length, { events, onBlock })`.
 *
 * Given an options object instead of a callback, the offline processor lands
 * each event on its exact frame (the block is computed in slices around it,
 * as `compute` does with `FaustTimedEvent`), calls `onBlock` after each block
 * so bargraphs can be read there, and returns the frames in the precision of
 * the DSP: `Float64Array`s for a DSP compiled with `-double`.
 *
 * These run real DSPs, compiled by libfaust: what is checked is the value of
 * a sample on a given frame, which a fake DSP would only echo back.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    instantiateFaustModuleFromFile,
    LibFaust,
    FaustCompiler,
    FaustBaseWebAudioDsp,
    FaustMonoDspGenerator,
    FaustPolyDspGenerator
} from '../../dist/esm/index.js';

const ROOT = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..'
);
const SAMPLE_RATE = 48000;
const BLOCK = 64;

/** The control on the output: a write shows on the very frame it lands. */
const LEVEL = 'process = hslider("v", 0, 0, 1, 0.001);';

/** A constant that a float cannot hold. */
const THIRD = 'process = 1.0 / 3.0;';

/** Counts frames, and shows the count on a bargraph. */
const COUNTER = 'process = 1 : +~_ : hbargraph("count", 0, 1e9);';

/** Doubles its input. */
const GAIN = 'process = _ * 2;';

const OSC = 'import("stdfaust.lib"); process = os.osc(440) * 0.5;';

const INSTRUMENT = `import("stdfaust.lib");
process = os.osc(hslider("freq", 440, 20, 3000, 1))
        * hslider("gain", 0.5, 0, 1, 0.01)
        * (button("gate") : en.adsr(0.01, 0.1, 0.9, 0.2));`;

/** @type {any} */ let compiler;

before(async () => {
    const faustModule = await instantiateFaustModuleFromFile(
        path.join(ROOT, 'libfaust-wasm', 'libfaust-wasm.js')
    );
    compiler = new FaustCompiler(new LibFaust(faustModule));
});

/**
 * A mono offline processor for `code`, named `t` (its paths are `/t/...`).
 *
 * @param {string} code
 * @param {string} [args]
 * @returns {Promise<any>}
 */
const mono = async (code, args = '') => {
    const factory = await compiler.createMonoDSPFactory('t', code, args);
    assert.ok(factory, `${code} has to compile`);
    const generator = new FaustMonoDspGenerator();
    return generator.createOfflineProcessor(SAMPLE_RATE, BLOCK, factory);
};

test('a -double DSP renders Float64Array frames, exact in double', async () => {
    const p = await mono(THIRD, '-double');
    assert.equal(p.isDouble, true);
    const out = p.render([], BLOCK, {});
    assert.ok(out[0] instanceof Float64Array);
    assert.equal(out[0][0], 1 / 3);
});

test('without options, the same DSP still renders Float32Array frames', async () => {
    const p = await mono(THIRD, '-double');
    const out = p.render([], BLOCK);
    assert.ok(out[0] instanceof Float32Array);
    assert.equal(out[0][0], Math.fround(1 / 3));
});

test('a single-precision DSP renders Float32Array frames either way', async () => {
    const p = await mono(THIRD);
    assert.equal(p.isDouble, false);
    assert.ok(p.render([], BLOCK, {})[0] instanceof Float32Array);
});

test('with no events, the timed render gives the samples of the plain one', async () => {
    const timed = (await mono(OSC)).render([], BLOCK * 5 + 7, {});
    const plain = (await mono(OSC)).render([], BLOCK * 5 + 7);
    assert.deepEqual(Array.from(timed[0]), Array.from(plain[0]));
    assert.ok(plain[0].some((x) => x !== 0));
});

test('a parameter event lands on its frame, inside a block', async () => {
    const p = await mono(LEVEL, '-double');
    const out = p.render([], BLOCK * 3, {
        events: [{ frame: 100, path: '/t/v', value: 0.5 }]
    })[0];
    assert.equal(out[99], 0);
    assert.equal(out[100], 0.5);
    assert.equal(out[BLOCK * 3 - 1], 0.5);
});

test('events are put in time order, and keep their order on one frame', async () => {
    const p = await mono(LEVEL, '-double');
    const out = p.render([], BLOCK * 4, {
        events: [
            { frame: 200, path: '/t/v', value: 0.75 },
            { frame: 10, path: '/t/v', value: 0.25 },
            { frame: 10, path: '/t/v', value: 0.5 }
        ]
    })[0];
    assert.equal(out[9], 0);
    assert.equal(out[10], 0.5);
    assert.equal(out[199], 0.5);
    assert.equal(out[200], 0.75);
});

test('a closure event runs on its frame, as a FaustTimedEvent does', async () => {
    const p = await mono(LEVEL, '-double');
    const out = p.render([], BLOCK * 2, {
        events: [{ frame: 70, apply: () => p.setParamValue('/t/v', 1) }]
    })[0];
    assert.equal(out[69], 0);
    assert.equal(out[70], 1);
});

test('no event is dropped: one before 0 lands at 0, one past the end after the render', async () => {
    const p = await mono(LEVEL, '-double');
    const out = p.render([], BLOCK, {
        events: [
            { frame: -5, path: '/t/v', value: 0.25 },
            { frame: BLOCK + 10, path: '/t/v', value: 0.75 }
        ]
    })[0];
    assert.equal(out[0], 0.25);
    assert.equal(out[BLOCK - 1], 0.25);
    assert.equal(p.getParamValue('/t/v'), 0.75);
});

test('a frame that is not a finite number is refused before anything renders', async () => {
    const p = await mono(LEVEL);
    let blocks = 0;
    assert.throws(
        () =>
            p.render([], BLOCK, {
                events: [{ frame: NaN, path: '/t/v', value: 1 }],
                onBlock: () => blocks++
            }),
        RangeError
    );
    assert.equal(blocks, 0);
});

test('onBlock follows the blocks, and reads the bargraph at their end', async () => {
    const p = await mono(COUNTER, '-double');
    /** @type {[number, number, number, number][]} */
    const seen = [];
    const out = p.render([], BLOCK * 3, {
        // An event splits the block it falls in, not the calls to onBlock.
        events: [{ frame: 30, apply: () => {} }],
        onBlock: ({ start, frames, outputs }) =>
            seen.push([
                start,
                frames,
                outputs[0][frames - 1],
                p.getParamValue('/t/count')
            ])
    });
    assert.deepEqual(seen, [
        [0, BLOCK, BLOCK, BLOCK],
        [BLOCK, BLOCK, 2 * BLOCK, 2 * BLOCK],
        [2 * BLOCK, BLOCK, 3 * BLOCK, 3 * BLOCK]
    ]);
    assert.equal(out[0][BLOCK * 3 - 1], 3 * BLOCK);
});

test('the last block can be short, and onBlock says so', async () => {
    const p = await mono(COUNTER);
    /** @type {number[]} */
    const frames = [];
    const out = p.render([], BLOCK + 5, {
        onBlock: (block) => frames.push(block.frames)
    });
    assert.deepEqual(frames, [BLOCK, 5]);
    assert.equal(out[0].length, BLOCK + 5);
});

test('a short last block ends the render on its last frame', async () => {
    // The bargraph counts the frames the DSP computed: 69, not the 128 of
    // two whole blocks
    const p = await mono(COUNTER);
    p.render([], BLOCK + 5, {});
    assert.equal(p.getParamValue('/t/count'), BLOCK + 5);
});

test('renders of any length continue each other', async () => {
    const p = await mono(OSC, '-double');
    const first = p.render([], 100, {})[0];
    const second = p.render([], 100, {})[0];
    const whole = (await mono(OSC, '-double')).render([], 200, {})[0];
    assert.deepEqual([...first, ...second], Array.from(whole));
});

test('a polyphonic render of any length continues itself too', async () => {
    const generator = new FaustPolyDspGenerator();
    await generator.compile(compiler, 'inst', INSTRUMENT, '-double');
    const make = () => generator.createOfflineProcessor(SAMPLE_RATE, BLOCK, 2);
    const note = (/** @type {any} */ p) => [
        { frame: 3, apply: () => p.keyOn(0, 69, 100) }
    ];
    const p = await make();
    const first = p.render([], 100, { events: note(p) })[0];
    const second = p.render([], 100, {})[0];
    const q = await make();
    const whole = q.render([], 200, { events: note(q) })[0];
    assert.deepEqual([...first, ...second], Array.from(whole));
});

test('a block larger than the memory the module came with renders', async () => {
    const factory = await compiler.createMonoDSPFactory(
        't',
        'process = _, _;',
        '-double'
    );
    const big = 16384;
    const p = await new FaustMonoDspGenerator().createOfflineProcessor(
        SAMPLE_RATE,
        big,
        factory
    );
    const x = new Float64Array(big * 2).fill(0.5);
    const out = p.render([x, x], big * 2, {});
    assert.equal(out[1][big + 1], 0.5);
});

test('compute refuses a count that is not a whole number within the buffer', async () => {
    const p = await mono(LEVEL);
    const dsp = /** @type {any} */ (p).fDSPCode;
    for (const count of [-1, BLOCK + 1, 1.5, NaN]) {
        assert.throws(
            () => dsp.compute([], [new Float32Array(BLOCK)], undefined, count),
            RangeError,
            String(count)
        );
    }
});

test('Float64Array inputs reach a -double DSP whole, and a short input is followed by silence', async () => {
    const p = await mono(GAIN, '-double');
    const input = Float64Array.from(
        { length: BLOCK + 6 },
        (_, i) => (i + 1) / 3
    );
    const out = p.render([input], BLOCK * 3, {})[0];
    assert.equal(out[0], 2 / 3);
    assert.equal(out[BLOCK + 5], (2 * (BLOCK + 6)) / 3);
    // Not the tail of the previous block again.
    for (let i = BLOCK + 6; i < BLOCK * 3; i++) assert.equal(out[i], 0);
});

test('renders whose length is a multiple of the buffer continue each other', async () => {
    const p = await mono(OSC, '-double');
    const first = p.render([], BLOCK * 2, {})[0];
    const second = p.render([], BLOCK * 2, {})[0];
    const whole = (await mono(OSC, '-double')).render([], BLOCK * 4, {})[0];
    assert.deepEqual([...first, ...second], Array.from(whole));
});

test('a note started by an event sounds from its frame, not from its block', async () => {
    const generator = new FaustPolyDspGenerator();
    await generator.compile(compiler, 'inst', INSTRUMENT, '-double');
    assert.ok(generator.voiceFactory, 'the voices have to have compiled');
    const p = await generator.createOfflineProcessor(SAMPLE_RATE, BLOCK, 4);
    assert.ok(p, 'the offline processor has to exist');
    assert.equal(p.isDouble, true);
    const at = BLOCK * 2 + 17;
    const out = p.render([], BLOCK * 6, {
        events: [{ frame: at, apply: () => p.keyOn(0, 69, 100) }]
    })[0];
    assert.ok(out instanceof Float64Array);
    for (let i = 0; i < at; i++) assert.equal(out[i], 0, `frame ${i}`);
    assert.ok(out.subarray(at + 1).some((x) => x !== 0));
    assert.equal(p.getNumActiveVoices(), 1);
});

test("a stolen voice's second half reads the second half of the block's inputs", async () => {
    // One voice that passes its input through while its gate is up. A second
    // note steals it: the crossfade block renders the old note (gate down,
    // silence) on its first half, then the new one, which has to read the
    // inputs from the middle of the block on, as poly-dsp.h's computeSlice
    // gives them, faded in from 1/32.
    const generator = new FaustPolyDspGenerator();
    await generator.compile(
        compiler,
        'thru',
        'freq = hslider("freq", 440, 20, 20000, 0.01); gain = hslider("gain", 0.8, 0, 1, 0.001); process = _ * (button("gate") + 0 * (freq + gain));',
        '-double'
    );
    const p = await generator.createOfflineProcessor(SAMPLE_RATE, BLOCK, 1);
    const ramp = Float64Array.from({ length: BLOCK * 3 }, (_, i) => i % BLOCK);
    const log = console.log;
    console.log = () => {};
    let out;
    try {
        out = p.render([ramp], BLOCK * 3, {
            events: [
                { frame: 0, apply: () => p.keyOn(0, 60, 100) },
                // at the top of the second block: the steal crossfades at
                // the top of the third
                { frame: BLOCK, apply: () => p.keyOn(0, 64, 100) }
            ]
        })[0];
    } finally {
        console.log = log;
    }
    const half = BLOCK / 2;
    const third = out.subarray(BLOCK * 2);
    for (let i = 0; i < half; i++) assert.equal(third[i], 0, `frame ${i}`);
    for (let i = 0; i < half; i++) {
        assert.equal(third[half + i], ((half + i) * (i + 1)) / half);
    }
});

test('a steal says nothing unless gDebug is set, as poly-dsp.h without POLY_DSP_DEBUG', async () => {
    const generator = new FaustPolyDspGenerator();
    await generator.compile(compiler, 'inst', INSTRUMENT, '-double');
    const p = await generator.createOfflineProcessor(SAMPLE_RATE, BLOCK, 1);
    const said = [];
    const log = console.log;
    console.log = (...a) => said.push(a.join(' '));
    try {
        p.keyOn(0, 60, 100);
        p.keyOn(0, 64, 100);
        p.keyOff(0, 70, 0);
        assert.deepEqual(said, []);
        FaustBaseWebAudioDsp.gDebug = true;
        p.keyOn(0, 67, 100);
        p.keyOff(0, 71, 0);
        assert.ok(
            said.some((l) => /Steal/.test(l)),
            said.join('\n')
        );
        assert.ok(
            said.some((l) => /not found/.test(l)),
            said.join('\n')
        );
    } finally {
        FaustBaseWebAudioDsp.gDebug = false;
        console.log = log;
    }
});

test('render without options follows an input ending inside a block with silence', async () => {
    const length = BLOCK + 6;
    const input = Float32Array.from({ length }, (_, i) => i + 1);
    const expected = Array.from({ length: BLOCK * 3 }, (_, i) =>
        i < length ? i + 1 : 0
    );

    const monoOut = (await mono('process = _;')).render([input], BLOCK * 3)[0];
    assert.deepEqual(Array.from(monoOut), expected, 'mono');

    const generator = new FaustPolyDspGenerator();
    await generator.compile(
        compiler,
        'thru',
        'process = _ * button("gate"); effect = _;',
        ''
    );
    const poly = await generator.createOfflineProcessor(SAMPLE_RATE, BLOCK, 1);
    assert.ok(poly, 'the offline processor has to exist');
    poly.keyOn(0, 60, 100);
    const polyOut = poly.render([input], BLOCK * 3)[0];
    assert.deepEqual(Array.from(polyOut), expected, 'poly');
});
