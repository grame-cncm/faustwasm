/**
 * MIDI controllers on a button or a checkbox.
 *
 * The DSP JSON gives a button or a checkbox no `min`/`max`. The C++ MidiUI
 * registers them over 0..1 for every MIDI mapping (`addGenericZone(zone, 0,
 * 1)` in faust's `architecture/faust/gui/MidiUI.h`), so CC 127 turns one on
 * and CC 0 off. Without that default, remapping a controller value onto an
 * undefined range gave NaN, and the button could not be used any more, even
 * with the mouse (grame-cncm/faustide#62).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FaustPolyWebAudioDsp } from '../../dist/esm/index.js';

/** A polyphonic DSP over an inert wasm instance, with the given UI items. */
function dspWith(items) {
    const json = {
        name: 'probe',
        inputs: 0,
        outputs: 1,
        size: 16,
        ui: [{ type: 'vgroup', label: 'probe', items }]
    };
    const inertApi = {
        init: () => {},
        instanceInit: () => {},
        instanceClear: () => {},
        instanceConstants: () => {},
        instanceResetUserInterface: () => {},
        setParamValue: () => {},
        getParamValue: () => 0,
        compute: () => {},
        getNumInputs: () => 0,
        getNumOutputs: () => 1
    };
    const instance = {
        memory: new WebAssembly.Memory({ initial: 1 }),
        voices: 2,
        voiceAPI: inertApi,
        effectAPI: undefined,
        effectJSON: undefined,
        mixerAPI: { clearOutput: () => {}, mixCheckVoice: () => 0, fadeOut: () => {} },
        voiceJSON: JSON.stringify(json)
    };
    const dsp = new FaustPolyWebAudioDsp(/** @type {any} */ (instance), 48000, 2, 128, {});
    const set = [];
    /** @type {any} */ (dsp).setParamValue = (path, value) => set.push([path, value]);
    return { dsp, set };
}

test('a MIDI controller drives a button and a checkbox over 0..1', () => {
    const { dsp, set } = dspWith([
        { type: 'button', label: 'b', address: '/probe/b', index: 0, meta: [{ midi: 'ctrl 58 1' }] },
        { type: 'checkbox', label: 'c', address: '/probe/c', index: 4, meta: [{ midi: 'ctrl 59' }] }
    ]);
    dsp.ctrlChange(0, 58, 127);
    dsp.ctrlChange(0, 59, 127);
    dsp.ctrlChange(0, 58, 0);
    dsp.ctrlChange(0, 59, 0);
    assert.deepEqual(set, [
        ['/probe/b', 1],
        ['/probe/c', 1],
        ['/probe/b', 0],
        ['/probe/c', 0]
    ]);
});

test('a pitch wheel drives a checkbox over 0..1', () => {
    const { dsp, set } = dspWith([
        { type: 'checkbox', label: 'c', address: '/probe/c', index: 0, meta: [{ midi: 'pitchwheel' }] }
    ]);
    dsp.pitchWheel(0, 16383);
    dsp.pitchWheel(0, 0);
    assert.deepEqual(set.map(([, value]) => value), [1, 0]);
});

test('a slider keeps its own range', () => {
    const { dsp, set } = dspWith([
        { type: 'hslider', label: 'v', address: '/probe/v', index: 0, init: 0, min: 10, max: 20, step: 0.1, meta: [{ midi: 'ctrl 7' }] }
    ]);
    dsp.ctrlChange(0, 7, 127);
    assert.deepEqual(set, [['/probe/v', 20]]);
});

test('a pitch wheel mapping takes a channel, and pitchbend is the same', () => {
    for (const name of ['pitchwheel', 'pitchbend']) {
        const { dsp, set } = dspWith([
            { type: 'checkbox', label: 'c', address: '/probe/c', index: 0, meta: [{ midi: `${name} 2` }] }
        ]);
        // Channels are 1..16 in the metadata, 0..15 in the calls
        dsp.pitchWheel(0, 16383);
        assert.deepEqual(set, [], `${name} 2 ignores channel 1`);
        dsp.pitchWheel(1, 16383);
        assert.deepEqual(set, [['/probe/c', 1]], `${name} 2 follows channel 2`);
    }
});
