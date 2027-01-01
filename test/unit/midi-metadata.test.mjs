/**
 * How `[midi:...]` metadata is read.
 *
 * The C++ MidiUI reads it with sscanf (`"ctrl %u %u"`, faust's
 * `architecture/faust/gui/MidiUI.h`), where a space stands for any amount of
 * white space, none included, and what follows the last number is ignored. The
 * same program has to answer the same messages here. `[midi:ctrl 7  2]`, with
 * two spaces, used to lose its channel and follow all of them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaustMonoWebAudioDsp } from '../../dist/esm/index.js';

/** The messages sent to every mapping, each on channels 1 and 2. */
const MESSAGES = {
    ctrl: (dsp, channel) => dsp.ctrlChange(channel, 7, 127),
    keyOn: (dsp, channel) => dsp.keyOn(channel, 7, 127),
    keyOff: (dsp, channel) => dsp.keyOff(channel, 7, 127),
    wheel: (dsp, channel) => dsp.pitchWheel(channel, 16383)
};

/** The messages that drive a slider with this metadata, as `name channel`. */
function drivenBy(midi) {
    const items = [
        { type: 'hslider', label: 'v', address: '/probe/v', index: 0, init: 0, min: 0, max: 1, step: 0.1, meta: [{ midi }] }
    ];
    const json = { name: 'probe', inputs: 0, outputs: 1, size: 16, ui: [{ type: 'vgroup', label: 'probe', items }] };
    const api = {
        init: () => {},
        setParamValue: () => {},
        getParamValue: () => 0,
        compute: () => {},
        getNumInputs: () => 0,
        getNumOutputs: () => 1
    };
    const instance = { memory: new WebAssembly.Memory({ initial: 1 }), api, json: JSON.stringify(json) };
    const dsp = new FaustMonoWebAudioDsp(/** @type {any} */ (instance), 48000, 4, 128, {});
    let driven = false;
    /** @type {any} */ (dsp).setParamValue = () => (driven = true);
    const result = [];
    for (const [name, send] of Object.entries(MESSAGES)) {
        for (const channel of [0, 1]) {
            driven = false;
            send(dsp, channel);
            // Channels are 1..16 in the metadata, 0..15 in the calls
            if (driven) result.push(`${name} ${channel + 1}`);
        }
    }
    return result;
}

/** What each keyword answers to, on the given channels. */
const KEYWORDS = {
    ctrl: ['ctrl'],
    key: ['keyOn', 'keyOff'],
    keyon: ['keyOn'],
    keyoff: ['keyOff']
};
const on = (names, channels) => names.flatMap((name) => channels.map((channel) => `${name} ${channel}`));

for (const [keyword, names] of Object.entries(KEYWORDS)) {
    test(`${keyword} is read with any spacing`, () => {
        for (const form of ['7', ' 7', '  7', '\t7', ' 7 0', ' 7 x']) {
            assert.deepEqual(drivenBy(keyword + form), on(names, [1, 2]), JSON.stringify(keyword + form));
        }
        for (const form of ['7 2', ' 7 2', ' 7  2', '  7 2', ' 7\t2', ' 7 2 x']) {
            assert.deepEqual(drivenBy(keyword + form), on(names, [2]), JSON.stringify(keyword + form));
        }
    });

    test(`${keyword} with another number, or none, answers nothing`, () => {
        // 200 is past the last MIDI number: no message carries it, and the
        // DSP must still be created
        for (const form of ['', ' x', ' 72', ' 200', '200 1']) {
            assert.deepEqual(drivenBy(keyword + form), [], JSON.stringify(keyword + form));
        }
    });
}

test('pitchwheel and pitchbend are read with any spacing', () => {
    for (const keyword of ['pitchwheel', 'pitchbend']) {
        for (const form of ['', ' ', ' 0', '0']) {
            assert.deepEqual(drivenBy(keyword + form), on(['wheel'], [1, 2]), JSON.stringify(keyword + form));
        }
        for (const form of ['2', ' 2', '  2', '\t2', ' 2 x']) {
            assert.deepEqual(drivenBy(keyword + form), on(['wheel'], [2]), JSON.stringify(keyword + form));
        }
        assert.deepEqual(drivenBy(`${keyword} x`), [], `${keyword} x`);
    }
});
