/**
 * `instantiateFaustModule`: libfaust from its emscripten module and its two
 * binary files, without the `blob:` import of `instantiateFaustModuleFromFile`.
 *
 * The module is `libfaust-wasm/libfaust-wasm.mjs`, which `npm run build-esm`
 * writes from `libfaust-wasm.js` (build-libfaust-esm.js), imported here the
 * way an application imports it. The files come in each form the function
 * takes -- bytes, a `Response`, a URL fetched from a local server -- and each
 * instance has to compile a program that imports the standard library, which
 * proves the `.data` file system is there, not only the compiler.
 *
 * The same check in a browser, under a Content Security Policy without
 * `blob:`, is `npm run test-browser` (test/browser/no-blob.mjs).
 *
 * Also `instantiateFaustModuleFromFile` under Node, on both ways it gets `fs`
 * and `url`: `process.getBuiltinModule`, and the `import()` of older Node.
 * Neither may be an `import` of a literal `fs` or `url` in `dist/esm`, which a
 * bundler building a page resolves, and then warns it externalized.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    instantiateFaustModule,
    instantiateFaustModuleFromFile,
    LibFaust,
    FaustCompiler,
    FaustMonoDspGenerator
} from '../../dist/esm/index.js';

const ROOT = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..'
);
const LIBFAUST = path.join(ROOT, 'libfaust-wasm');
const MJS = path.join(LIBFAUST, 'libfaust-wasm.mjs');

const { default: FaustModule } = await import(MJS);

const wasmBytes = readFileSync(path.join(LIBFAUST, 'libfaust-wasm.wasm'));
const dataBytes = readFileSync(path.join(LIBFAUST, 'libfaust-wasm.data'));

/** Programs compiled so far, to make each one new. */
let compiled = 0;

/**
 * Compile a program with a libfaust instance and render a block of it.
 *
 * The program uses the standard library, so it compiles only with the `.data`
 * loaded. And it is a new one each time: `FaustCompiler` keeps the factories
 * it compiled, for every instance, so a program compiled before would come
 * from that cache without reaching this libfaust at all.
 *
 * @param {any} faustModule
 */
const compileAndRender = async (faustModule) => {
    const compiler = new FaustCompiler(new LibFaust(faustModule));
    const generator = new FaustMonoDspGenerator();
    const code = `import("stdfaust.lib"); process = os.osc(${440 + compiled++}) * 0.5;`;
    const ok = await generator.compile(compiler, 'osc', code, '-ftz 2');
    assert.ok(ok, `osc compiles: ${compiler.getErrorMessage()}`);
    const processor = await generator.createOfflineProcessor(48000, 128);
    assert.ok(processor);
    const [out] = processor.render([], 128);
    assert.ok(
        out.some((sample) => sample !== 0),
        'the compiled program renders sound'
    );
    return compiler;
};

/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let origin;

before(async () => {
    const files = {
        '/libfaust-wasm.wasm': wasmBytes,
        '/libfaust-wasm.data': dataBytes
    };
    server = createServer((req, res) => {
        const body = files[/** @type {keyof typeof files} */ (req.url)];
        if (!body) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, {
            'content-type': 'application/octet-stream'
        }).end(body);
    });
    await new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () => resolve(undefined))
    );
    const address = /** @type {import('node:net').AddressInfo} */ (
        server.address()
    );
    origin = `http://127.0.0.1:${address.port}`;
});

after(() => {
    server?.close();
});

test('libfaust-wasm.mjs is an ES module with FaustModule as its default export', () => {
    const source = readFileSync(MJS, 'utf8');
    assert.equal(typeof FaustModule, 'function');
    assert.match(source, /\nexport default FaustModule;\n$/);
    // The CommonJS/AMD tail is gone: webpack refuses a write to
    // `module.exports` in an ES module
    assert.doesNotMatch(source, /module\.exports/);
    assert.doesNotMatch(source, /define\(\[\]/);
});

test('instantiateFaustModule takes the files as bytes', async () => {
    // A Node Buffer: a view, which may share a larger pool
    const faustModule = await instantiateFaustModule(FaustModule, {
        wasm: wasmBytes,
        data: new Uint8Array(dataBytes)
    });
    await compileAndRender(faustModule);
});

test('instantiateFaustModule takes the files as ArrayBuffers, and leaves them to the caller', async () => {
    const wasm = wasmBytes.buffer.slice(
        wasmBytes.byteOffset,
        wasmBytes.byteOffset + wasmBytes.byteLength
    );
    const data = dataBytes.buffer.slice(
        dataBytes.byteOffset,
        dataBytes.byteOffset + dataBytes.byteLength
    );
    const first = await instantiateFaustModule(FaustModule, { wasm, data });
    // Emscripten keeps the package data in its file system without copying:
    // were it the caller's buffer, writing to it would change libfaust's
    // libraries, and a second instance would share them
    new Uint8Array(data).fill(0);
    await compileAndRender(first);
    const second = await instantiateFaustModule(FaustModule, {
        wasm,
        data: dataBytes
    });
    await compileAndRender(second);
    assert.equal(wasm.byteLength, wasmBytes.byteLength, 'not detached');
});

test('instantiateFaustModule takes Responses, and promises of them', async () => {
    const faustModule = await instantiateFaustModule(FaustModule, {
        wasm: new Response(wasmBytes),
        data: Promise.resolve(new Response(dataBytes))
    });
    await compileAndRender(faustModule);
});

test('instantiateFaustModule fetches URLs', async () => {
    const faustModule = await instantiateFaustModule(FaustModule, {
        wasm: `${origin}/libfaust-wasm.wasm`,
        data: new URL('/libfaust-wasm.data', origin)
    });
    const compiler = await compileAndRender(faustModule);
    // The same compiler as the one instantiateFaustModuleFromFile loads
    const fromFile = new LibFaust(
        await instantiateFaustModuleFromFile(
            path.join(LIBFAUST, 'libfaust-wasm.js')
        )
    );
    assert.equal(compiler.version(), fromFile.version());
});

test('a file that cannot be fetched fails with its URL, a bad argument with a TypeError', async () => {
    await assert.rejects(
        instantiateFaustModule(FaustModule, {
            wasm: `${origin}/libfaust-wasm.wasm`,
            data: `${origin}/missing.data`
        }),
        /cannot fetch libfaust-wasm\.data from http:\/\/127\.0\.0\.1:\d+\/missing\.data: 404/
    );
    await assert.rejects(
        instantiateFaustModule(FaustModule, {
            wasm: wasmBytes,
            data: new Response('', { status: 404 })
        }),
        /cannot read libfaust-wasm\.data from a response with status 404/
    );
    await assert.rejects(
        // @ts-expect-error: the data file is missing
        instantiateFaustModule(FaustModule, { wasm: wasmBytes }),
        TypeError
    );
    await assert.rejects(
        // @ts-expect-error: the module comes first
        instantiateFaustModule({ wasm: wasmBytes, data: dataBytes }),
        TypeError
    );
    await assert.rejects(
        instantiateFaustModule(FaustModule, {
            wasm: wasmBytes,
            // @ts-expect-error: not a file
            data: 42
        }),
        TypeError
    );
});

test('instantiateFaustModuleFromFile reads its files without getBuiltinModule too', async () => {
    const getBuiltinModule = process.getBuiltinModule;
    assert.equal(typeof getBuiltinModule, 'function', 'Node 20.16 or later');
    let faustModule;
    try {
        // As on Node before 20.16
        // @ts-expect-error: the property is not optional in @types/node
        delete process.getBuiltinModule;
        faustModule = await instantiateFaustModuleFromFile(
            path.join(LIBFAUST, 'libfaust-wasm.js')
        );
    } finally {
        process.getBuiltinModule = getBuiltinModule;
    }
    await compileAndRender(faustModule);
});

test('dist/esm imports neither fs nor url by name, which a bundler would resolve', () => {
    const bundle = readFileSync(path.join(ROOT, 'dist/esm/index.js'), 'utf8');
    const fsOrUrl = `["'](?:node:)?(?:fs|url)["']`;
    // `import("fs")`, `require('url')`..., whatever comments lie in between
    const call = new RegExp(
        `\\b(?:import|require)\\s*\\((?:\\s*/\\*[\\s\\S]*?\\*/)*\\s*${fsOrUrl}`
    );
    assert.doesNotMatch(bundle, call);
    // A static import is hoisted to the head of the bundle. Further down,
    // `import ... from "url"` is the text of the module written for Node.
    const head = bundle.slice(0, bundle.search(/^(?!import\b|\/\/|\s*$)/m));
    assert.doesNotMatch(head, new RegExp(`\\bfrom\\s*${fsOrUrl}`));
    assert.match(bundle, /getBuiltinModule\(name\)/);
});
