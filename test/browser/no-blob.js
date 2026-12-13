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
 *   to `createNode` as `workletURL`;
 * - the FFT processor from `fft-worklet.js`, the module an application writes:
 *   it imports `dist/worklet/faust-fft-processor.js` and registers it with its
 *   FFT (`fft-utils.js`), and is given to `createFFTNode` as `workletURL`.
 *
 * It compiles a mono and a poly program, renders each through its node in an
 * OfflineAudioContext, and requires the samples to match `FaustOfflineProcessor`
 * on the same input and the same schedule; the same for a poly program whose
 * node `createFaustNode` creates, given the compiler and `workletURL`. No offline processor does FFT, so
 * the FFT node is held to the signal its program must give: the input, delayed
 * by the frames in flight, then filtered and attenuated by its controls. The
 * blob paths are tried too, and must be refused, or the policy was not in
 * force and the rest proves nothing.
 *
 * The result goes back to the runner as a POST to /result.
 */
const SAMPLE_RATE = 48000;
const BLOCK = 128;
const FRAMES = BLOCK * 64;
const WORKLET_URL = '/dist/worklet/faust-processor.js';
const FFT_WORKLET_URL = '/test/browser/fft-worklet.js';

/**
 * Three inputs (real, imaginary, bin), two outputs (real, imaginary): the bins
 * below `cut` pass, times `gain`.
 */
const SPECTRAL = `process(r, i, b) = r * m, i * m
with { m = hslider("gain", 1, 0, 1, 0.01) * (b < nentry("cut", 1000, 0, 1000, 1)); };`;

/** 64-point frames, hop 16, periodic Hann: the input comes back 48 frames late */
const FFT_OPTIONS = { fftSize: 64, fftOverlap: 4, defaultWindowFunction: 0 };
const FFT_LATENCY = 48;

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
        FaustDspGenerator,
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

    // B, createFaustNode: the poly node it picks from [nvoices:4]
    {
        const code = `declare options "[nvoices:4]";\n${INSTRUMENT}`;
        const context = offlineContext(1);
        const node = await new FaustDspGenerator().createFaustNode(context, {
            name: 'auto',
            code,
            compiler,
            workletURL: WORKLET_URL
        });
        check(
            'createFaustNode: a poly node of the shared module',
            node &&
                typeof node.keyOn === 'function' &&
                node.parameters.size === 0 &&
                context.added.join() === WORKLET_URL,
            node ? context.added.join(', ') : 'null'
        );
        node.connect(context.destination);
        const volume = pathOf(node, 'volume');
        const volumeAtStart = node.getParamValue(volume);
        const schedule = [
            [300, (dsp, t) => dsp.keyOn(0, 62, 110, t)],
            [900, (dsp, t) => dsp.keyOn(0, 69, 90, t)],
            [1300, (dsp, t) => dsp.setParamValue(volume, 0.3, t)],
            [2500, (dsp, t) => dsp.keyOff(0, 62, 0, t)]
        ];
        for (const [frame, apply] of schedule) apply(node, frame / SAMPLE_RATE);
        await barrier(node, volume, volumeAtStart);
        const rendered = await context.startRendering();

        const poly = new FaustPolyDspGenerator();
        await poly.compile(compiler, 'auto', code, '-ftz 2');
        const offline = await poly.createOfflineProcessor(
            SAMPLE_RATE,
            BLOCK,
            4
        );
        compare(
            'createFaustNode poly node = FaustOfflineProcessor',
            rendered,
            offline.render([], FRAMES, {
                events: schedule.map(([frame, apply]) => ({
                    frame,
                    apply: () => apply(offline)
                }))
            })
        );
    }

    // B, FFT: the application's module, its FFT, the program's controls
    {
        const spectral = new FaustMonoDspGenerator();
        check(
            'spectral program compiles',
            await spectral.compile(compiler, 'spectral', SPECTRAL, '-ftz 2'),
            compiler.getErrorMessage()
        );
        const context = offlineContext(1);
        const node = await spectral.createFFTNode(context, {
            workletURL: FFT_WORKLET_URL,
            fftOptions: FFT_OPTIONS
        });
        const params = node ? [...node.parameters.keys()].sort() : [];
        check(
            'FFT node of the application module, with the FFT AudioParams only',
            params.join() === 'fftOverlap,fftSize,noIFFT,windowFunction' &&
                context.added.join() === FFT_WORKLET_URL,
            `${params.join(', ')}; added ${context.added.join(', ')}`
        );
        // Sines on bins 3 and 20 of a 64-point frame
        const low = (n) => 0.5 * Math.sin((2 * Math.PI * 3 * n) / 64);
        const sines = Float32Array.from(
            { length: FRAMES },
            (_, n) => low(n) + 0.3 * Math.sin((2 * Math.PI * 20 * n) / 64)
        );
        const buffer = context.createBuffer(1, FRAMES, SAMPLE_RATE);
        buffer.copyToChannel(sines, 0);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(node);
        node.connect(context.destination);
        source.start(0);

        const gain = pathOf(node, 'gain');
        node.setParamValue(pathOf(node, 'cut'), 10, 1280 / SAMPLE_RATE);
        node.setParamValue(gain, 0.5, 2560 / SAMPLE_RATE);
        // The processor echoes a control once its FFT is there, so this also
        // waits for `getFFT`
        await barrier(node, gain, 1);
        const output = (await context.startRendering()).getChannelData(0);

        const error = (from, to, expected) => {
            let worst = 0;
            for (let n = from; n < to; n++)
                worst = Math.max(worst, Math.abs(output[n] - expected(n)));
            return worst;
        };
        const settled = 64 + FFT_LATENCY;
        const errors = [
            error(256, 1280, (n) => sines[n - FFT_LATENCY]),
            error(1280 + settled, 2560, (n) => low(n - FFT_LATENCY)),
            error(2560 + settled, FRAMES, (n) => low(n - FFT_LATENCY) / 2)
        ];
        check(
            'FFT: the input comes back, then filtered by cut, then halved by gain',
            errors.every((e) => e < 1e-5),
            `worst errors ${errors.map((e) => e.toExponential(1)).join(', ')}`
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
        const { default: FFTUtils } =
            await import('/test/browser/fft-utils.js');
        const spectral = new FaustMonoDspGenerator();
        await spectral.compile(compiler, 'spectral_blob', SPECTRAL, '-ftz 2');
        let error = null;
        try {
            await spectral.createFFTNode(offlineContext(1), FFTUtils);
        } catch (e) {
            error = e;
        }
        check(
            'the policy refuses createFFTNode without workletURL (blob: module)',
            error,
            error ? error.message || error.name : 'it loaded'
        );
    }
    {
        // Its own libfaust, from libfaust-wasm.js beside the page, imported
        // from a blob: URL; it reports failure as null
        const node = await new FaustDspGenerator().createFaustNode(
            offlineContext(1),
            'auto_blob',
            OSC
        );
        check(
            'the policy refuses createFaustNode without a compiler (blob: import)',
            node === null,
            node ? 'it loaded' : 'null'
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
