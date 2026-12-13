import type { FaustModule, FaustModuleFactory } from './types';

/**
 * One of the two binary files of libfaust-wasm: its bytes, or where to fetch
 * them.
 *
 * A string or a `URL` is fetched with `fetch`, relative to the page in a
 * browser. Node's `fetch` reads no `file:` URL: there, pass the bytes
 * (`fs.readFileSync(...)`). A `Response`, or a `Blob`, is read whole.
 */
export type FaustModuleFile =
    ArrayBuffer | ArrayBufferView | Blob | Response | string | URL;

/** The two binary files of libfaust-wasm, as `instantiateFaustModule` takes them. */
export interface FaustModuleFiles {
    /** `libfaust-wasm.wasm`, the compiler */
    wasm: FaustModuleFile | Promise<FaustModuleFile>;
    /** `libfaust-wasm.data`, the Faust libraries of its file system */
    data: FaustModuleFile | Promise<FaustModuleFile>;
}

/**
 * The bytes of one file, in an `ArrayBuffer` of its own.
 *
 * Bytes the caller handed over are copied. Emscripten keeps the package data
 * in its file system without copying it, so a buffer the caller still holds
 * (the one a bundle embeds, say, instantiated twice) must not become libfaust's
 * own; and a view of a larger buffer, as a Node `Buffer` often is, has to be
 * cut to its own bytes anyway.
 */
const readFile = async (
    file: FaustModuleFile | Promise<FaustModuleFile>,
    what: string
): Promise<ArrayBuffer> => {
    const source = await file;
    if (typeof source === 'string' || source instanceof URL) {
        const response = await fetch(source);
        if (!response.ok)
            throw new Error(
                `Faust: cannot fetch ${what} from ${String(source)}: ${response.status} ${response.statusText}`
            );
        return response.arrayBuffer();
    }
    if (ArrayBuffer.isView(source))
        return new Uint8Array(
            source.buffer,
            source.byteOffset,
            source.byteLength
        ).slice().buffer;
    if (
        source instanceof ArrayBuffer ||
        (typeof SharedArrayBuffer !== 'undefined' &&
            source instanceof SharedArrayBuffer)
    )
        return new Uint8Array(source).slice().buffer;
    // A Response or a Blob, possibly from another realm, so not `instanceof`
    if (source && typeof (source as Blob).arrayBuffer === 'function') {
        const response = source as Response;
        if (response.ok === false)
            throw new Error(
                `Faust: cannot read ${what} from a response with status ${response.status} ${response.statusText}`
            );
        return (source as Blob).arrayBuffer();
    }
    throw new TypeError(
        `Faust: ${what} must be an ArrayBuffer, a typed array, a Blob, a Response or a URL`
    );
};

/**
 * Instantiate libfaust from its emscripten module and its two binary files.
 *
 * `FaustModule` is the default export of `libfaust-wasm/libfaust-wasm.mjs`
 * (the ES module form of `libfaust-wasm.js` this package ships), imported the
 * ordinary way, so that the application's bundler or the browser loads it like
 * any other module: unlike `instantiateFaustModuleFromFile`, nothing is
 * imported from a `blob:` URL, and a Content Security Policy needs no `blob:`
 * in `script-src`.
 *
 * ```js
 * import FaustModule from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
 * const faustModule = await instantiateFaustModule(FaustModule, {
 *     wasm: '/libfaust-wasm.wasm',
 *     data: '/libfaust-wasm.data'
 * });
 * ```
 *
 * @param FaustModule the emscripten module factory of libfaust-wasm
 * @param files `libfaust-wasm.wasm` and `libfaust-wasm.data`, as bytes or URLs
 */
const instantiateFaustModule = async (
    FaustModule: FaustModuleFactory,
    files: FaustModuleFiles
): Promise<FaustModule> => {
    if (typeof FaustModule !== 'function')
        throw new TypeError(
            'Faust: instantiateFaustModule takes the FaustModule function of libfaust-wasm first'
        );
    if (!files || files.wasm == null || files.data == null)
        throw new TypeError(
            'Faust: instantiateFaustModule needs both files, { wasm, data }'
        );
    const [wasmBinary, dataBinary] = await Promise.all([
        readFile(files.wasm, 'libfaust-wasm.wasm'),
        readFile(files.data, 'libfaust-wasm.data')
    ]);
    // In an AudioWorkletGlobalScope, emscripten's loader looks for the two
    // things a worker has and a worklet lacks.
    const g = globalThis as any;
    const inWorklet = !!g.AudioWorkletGlobalScope;
    if (inWorklet) {
        g.importScripts = () => {};
        g.self = { location: { href: '' } };
    }
    try {
        return await FaustModule({
            // Given, so the loader fetches neither file itself: where it would
            // look for them depends on the page, not on this package.
            wasmBinary,
            // libfaust-wasm preloads a single package, its .data file
            getPreloadedPackage: () => dataBinary
        });
    } finally {
        if (inWorklet) {
            delete g.importScripts;
            delete g.self;
        }
    }
};

export default instantiateFaustModule;
