/**
 * The page of test/browser/no-blob.mjs, which serves it under
 *
 *   Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'
 *
 * so no script, module or worklet can come from a `blob:` URL. Everything
 * this page needs comes from its own origin instead:
 *
 * - libfaust from `libfaust-wasm.mjs`, instantiated by `instantiateFaustModule`
 *   from the URLs of its two files;
 * - the AudioWorklet processors from `dist/worklet/faust-processor.js`, given
 *   to `createNode` as `workletURL`.
 *
 * It compiles a mono and a poly program, renders each through its node in an
 * OfflineAudioContext, and requires the samples to match `FaustOfflineProcessor`
 * on the same input and the same schedule. The two blob paths are tried too, and
 * must be refused, or the policy was not in force and the rest proves nothing.
 *
 * The result goes back to the runner as a POST to /result.
 */
const SAMPLE_RATE = 48000;
const BLOCK = 128;
const FRAMES = BLOCK * 64;
const WORKLET_URL = '/dist/worklet/faust-processor.js';

/** One input, two outputs, two controls. */
const FILTER = `import("stdfaust.lib");
process = _ * hslider("gain", 0.5, 0, 1, 0.01)
    <: _, fi.lowpass(2, hslider("cutoff", 1000, 50, 5000, 1));`;

/** Another program for the same context, which must reuse the module. */
const OSC = 'import("stdfaust.lib"); process = os.osc(220) * 0.2;';

/** An instrument and an effect with a control of its own. */
const INSTRUMENT = `import("stdfaust.lib");
process = os.osc(hslider("freq", 440, 20, 3000, 1))
        * hslider("gain", 0.5, 0, 1, 0.01)
        * (button("gate") : en.adsr(0.01, 0.1, 0.9, 0.2));
effect = _ * hslider("volume", 0.8, 0, 1, 0.01);`;

const violations = [];
document.addEventListener('securitypolicyviolation', (e) =>
    violations.push(`${e.effectiveDirective} refused ${e.blockedURI}`)
);

const results = { userAgent: navigator.userAgent, checks: [], violations };
const check = (name, ok, detail = '') =>
    results.checks.push({ name, ok: !!ok, detail: String(detail) });

/** The path of a control, from the end of it. */
const pathOf = (node, label) =>
    node.getParams().find((p) => p.endsWith(`/${label}`));

/** An OfflineAudioContext that counts its `addModule` calls. */
const offlineContext = (channels) => {
    const context = new OfflineAudioContext({
        numberOfChannels: channels,
        length: FRAMES,
        sampleRate: SAMPLE_RATE
    });
    const worklet = context.audioWorklet;
    const addModule = worklet.addModule.bind(worklet);
    context.added = [];
    worklet.addModule = (url, options) => {
        context.added.push(String(url));
        return addModule(url, options);
    };
    return context;
};

/**
 * Wait until the processor has handled every message posted so far.
 *
 * An OfflineAudioContext renders as fast as it can, so messages still on
 * their way when it starts would land late. A control written without a time
 * is applied on arrival and echoed back as `in-param`; once that echo is back,
 * everything posted before it has arrived. `value` has to be the one the
 * control starts the render with, so that the write changes nothing.
 */
const barrier = (node, path, value) =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`no echo of ${path}`)),
            10000
        );
        node.port.addEventListener('message', function echo(e) {
            if (e.data.type !== 'in-param' || e.data.path !== path) return;
            node.port.removeEventListener('message', echo);
            clearTimeout(timer);
            resolve();
        });
        node.setParamValue(path, value);
    });

/** Compare a rendered AudioBuffer with the offline processor's channels. */
const compare = (name, buffer, expected) => {
    let mismatches = 0;
    let first = -1;
    let worst = 0;
    let audible = false;
    for (let c = 0; c < expected.length; c++) {
        const got = buffer.getChannelData(c);
        for (let i = 0; i < FRAMES; i++) {
            if (got[i] !== 0) audible = true;
            const diff = Math.abs(got[i] - expected[c][i]);
            if (diff !== 0) {
                mismatches++;
                if (first === -1) first = c * FRAMES + i;
                worst = Math.max(worst, diff);
            }
        }
    }
    check(
        name,
        audible &&
            mismatches === 0 &&
            buffer.numberOfChannels === expected.length,
        mismatches
            ? `${mismatches} samples differ, first at ${first}, worst by ${worst}`
            : audible
              ? `${expected.length} x ${FRAMES} samples identical`
              : 'silent'
    );
};

const run = async () => {
    const faustwasm = await import('/dist/esm/index.js');
    const {
        instantiateFaustModule,
        instantiateFaustModuleFromFile,
        LibFaust,
        FaustCompiler,
        FaustMonoDspGenerator,
        FaustPolyDspGenerator
    } = faustwasm;
    const { default: FaustModule } =
        await import('/libfaust-wasm/libfaust-wasm.mjs');

    // A: libfaust from libfaust-wasm.mjs, its files fetched by URL
    const faustModule = await instantiateFaustModule(FaustModule, {
        wasm: '/libfaust-wasm/libfaust-wasm.wasm',
        data: '/libfaust-wasm/libfaust-wasm.data'
    });
    const libFaust = new LibFaust(faustModule);
    check('instantiateFaustModule loads libfaust', true, libFaust.version());
    const compiler = new FaustCompiler(libFaust);

    // B, mono: a node of the shared module, controls on their frame
    const mono = new FaustMonoDspGenerator();
    check(
        'mono program compiles',
        await mono.compile(compiler, 'filter', FILTER, '-ftz 2'),
        compiler.getErrorMessage()
    );
    const other = new FaustMonoDspGenerator();
    await other.compile(compiler, 'osc', OSC, '-ftz 2');
    const input = Float32Array.from(
        { length: FRAMES },
        (_, i) => Math.sin(i * 0.05) * 0.4
    );
    {
        const context = offlineContext(2);
        const node = await mono.createNode(context, {
            workletURL: WORKLET_URL
        });
        // Its WebAssembly.Module went through processorOptions, or this threw
        check(
            'mono node of the shared module, without AudioParams',
            node && node.parameters.size === 0,
            node && `${node.parameters.size} AudioParams`
        );
        // Same context, another program, and a poly node: no second addModule
        await other.createNode(context, { workletURL: WORKLET_URL });
        const poly = new FaustPolyDspGenerator();
        await poly.compile(compiler, 'inst', INSTRUMENT, '-ftz 2');
        await poly.createNode(context, { voices: 2, workletURL: WORKLET_URL });
        check(
            'one addModule for three nodes of two kinds in one context',
            context.added.length === 1 && context.added[0] === WORKLET_URL,
            context.added.join(', ')
        );

        const buffer = context.createBuffer(1, FRAMES, SAMPLE_RATE);
        buffer.copyToChannel(input, 0);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(node);
        node.connect(context.destination);
        source.start(0);

        const gain = pathOf(node, 'gain');
        const cutoff = pathOf(node, 'cutoff');
        const gainAtStart = node.getParamValue(gain);
        const events = [
            { frame: 300, path: gain, value: 0.25 },
            { frame: 1000, path: cutoff, value: 3000 },
            { frame: 1777, path: gain, value: 0.9 },
            { frame: 5000, path: cutoff, value: 200 }
        ];
        for (const { frame, path, value } of events)
            node.setParamValue(path, value, frame / SAMPLE_RATE);
        await barrier(node, gain, gainAtStart);
        const rendered = await context.startRendering();

        const offline = await mono.createOfflineProcessor(SAMPLE_RATE, BLOCK);
        compare(
            'mono: shared-module node = FaustOfflineProcessor',
            rendered,
            offline.render([input], FRAMES, { events })
        );
    }

    // B, poly: voices, notes on their frame, and the effect's control
    {
        const poly = new FaustPolyDspGenerator();
        check(
            'poly program compiles with its effect',
            (await poly.compile(compiler, 'inst', INSTRUMENT, '-ftz 2')) &&
                poly.effectFactory,
            compiler.getErrorMessage()
        );
        const context = offlineContext(1);
        const node = await poly.createNode(context, {
            voices: 4,
            workletURL: WORKLET_URL
        });
        check(
            'poly node of the shared module, without AudioParams',
            node && node.parameters.size === 0
        );
        node.connect(context.destination);
        const volume = pathOf(node, 'volume');
        const volumeAtStart = node.getParamValue(volume);
        const schedule = [
            [200, (dsp, t) => dsp.keyOn(0, 60, 100, t)],
            [700, (dsp, t) => dsp.keyOn(0, 67, 80, t)],
            [1000, (dsp, t) => dsp.setParamValue(volume, 0.5, t)],
            [1500, (dsp, t) => dsp.keyOff(0, 60, 0, t)],
            [3000, (dsp, t) => dsp.keyOn(0, 72, 127, t)],
            [6000, (dsp, t) => dsp.keyOff(0, 67, 0, t)]
        ];
        for (const [frame, apply] of schedule) apply(node, frame / SAMPLE_RATE);
        await barrier(node, volume, volumeAtStart);
        const rendered = await context.startRendering();

        const offline = await poly.createOfflineProcessor(
            SAMPLE_RATE,
            BLOCK,
            4
        );
        compare(
            'poly: shared-module node = FaustOfflineProcessor',
            rendered,
            offline.render([], FRAMES, {
                events: schedule.map(([frame, apply]) => ({
                    frame,
                    apply: () => apply(offline)
                }))
            })
        );
    }

    // The blob paths, which this policy has to refuse
    {
        const context = offlineContext(2);
        let error = null;
        try {
            await mono.createNode(context, 'filter_blob');
        } catch (e) {
            error = e;
        }
        check(
            'the policy refuses createNode without workletURL (blob: module)',
            error,
            error ? error.message || error.name : 'it loaded'
        );
    }
    {
        let error = null;
        try {
            await instantiateFaustModuleFromFile(
                '/libfaust-wasm/libfaust-wasm.js'
            );
        } catch (e) {
            error = e;
        }
        check(
            'the policy refuses instantiateFaustModuleFromFile (blob: import)',
            error,
            error ? error.message || error.name : 'it loaded'
        );
    }
};

try {
    await run();
} catch (e) {
    results.error = String((e && e.stack) || e);
}
// Violation reports are dispatched as tasks: let the last ones arrive
await new Promise((resolve) => setTimeout(resolve, 100));
await fetch('/result', { method: 'POST', body: JSON.stringify(results) });
document.body.textContent = 'done';
