/**
 * The generated PWA registers its service worker.
 *
 * `faust2wasm -pwa` writes an `index.js` that imports `faust-pwa.js`
 * dynamically, and the `FaustPWA` constructor is what registers
 * `service-worker.js`. A dynamic import resolves after the window's `load`
 * event, so a constructor that only listens for `load` never registers
 * anything: the app works online, is not installable and does not reload
 * offline, with nothing in the console to say so.
 *
 * Checked on the `faust-pwa.js` the CLI wrote, imported as the page imports
 * it, with the three globals the constructor reads replaced by fakes. As in
 * `test/unit/script-processor.test.mjs`, `navigator` is redefined rather than
 * assigned: Node 22 owns it as a getter-only accessor.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { outDir, readOut, runCliOk } from './runner.mjs';

/** The class under test, from the generated module. */
let FaustPWA;

/** The generated PWA, and a standalone page, which shares its worker. */
let dir;
let standaloneDir;

/** URLs passed to `navigator.serviceWorker.register`, in call order. */
let registered = [];

/** Listeners the constructor added for the window's `load` event. */
let loadListeners = [];

/** What `document.readyState` answers; set by each case. */
let readyState = 'loading';

/** The constructor only suspends the context and sets up its destination. */
const makeOptions = () => ({
    dspName: 'mono',
    audioContext: { destination: {}, suspend: () => {} }
});

before(async () => {
    dir = outDir('pwa-service-worker');
    runCliOk('faust2wasm', ['test/mono.dsp', dir, '-pwa']);
    standaloneDir = outDir('pwa-service-worker-standalone');
    runCliOk('faust2wasm', ['test/mono.dsp', standaloneDir, '-standalone']);

    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            serviceWorker: {
                // Left pending: the module only logs the outcome.
                register: (url) => {
                    registered.push(url);
                    return new Promise(() => {});
                }
            }
        }
    });
    globalThis.window = /** @type {any} */ ({
        addEventListener: (type, listener) => {
            if (type === 'load') loadListeners.push(listener);
        }
    });
    globalThis.document = /** @type {any} */ ({
        get readyState() {
            return readyState;
        }
    });

    ({ FaustPWA } = await import(
        pathToFileURL(path.join(dir, 'faust-pwa.js')).href
    ));
});

beforeEach(() => {
    registered = [];
    loadListeners = [];
});

test('registers at once when the page has already loaded', () => {
    // The real case: index.js awaits the import, load has fired by then.
    readyState = 'complete';
    new FaustPWA(makeOptions());
    assert.deepEqual(registered, ['./service-worker.js']);
});

test('waits for load when the page is still loading', () => {
    readyState = 'interactive';
    new FaustPWA(makeOptions());
    assert.deepEqual(registered, [], 'nothing before the load event');
    assert.equal(loadListeners.length, 1);

    loadListeners[0]();
    assert.deepEqual(registered, ['./service-worker.js']);
});

/**
 * Install the worker a build wrote, in a context of its own.
 *
 * The cache is the browser's in what matters here: `addAll` fetches every
 * URL and fails as a whole when one answer is not ok, which fails the
 * install. `failing` answers 503, a server or a network that lets one file
 * down.
 *
 * @param {string} buildDir
 * @param {string[]} [failing] - URLs, as the worker lists them
 * @returns {Promise<{ installed: Promise<unknown>, cached: string[], fetched: string[] }>}
 */
const installWorker = async (buildDir, failing = []) => {
    /** @type {Record<string, (event: any) => void>} */
    const listeners = {};
    /** @type {string[]} */
    const fetched = [];
    /** @type {string[]} */
    const cached = [];
    const fetch = async (url) => {
        fetched.push(url);
        return failing.includes(url)
            ? new Response('Service Unavailable', { status: 503 })
            : new Response(fs.readFileSync(path.join(buildDir, url)));
    };
    const fetchAll = async (urls) => {
        const responses = await Promise.all(urls.map(fetch));
        if (responses.some((response) => !response.ok))
            throw new TypeError('Request failed');
        cached.push(...urls);
    };
    const cache = {
        addAll: fetchAll,
        add: (url) => fetchAll([url]),
        put: async () => {},
        match: async () => undefined
    };
    const context = vm.createContext({
        self: { addEventListener: (type, listener) => (listeners[type] = listener) },
        caches: { open: async () => cache },
        fetch,
        Response,
        Headers,
        console: { log() {}, error() {} }
    });
    vm.runInContext(readOut(buildDir, 'service-worker.js'), context);
    let installed = Promise.resolve();
    listeners.install({ waitUntil: (promise) => (installed = promise) });
    // Settled either way before the caller looks at what was fetched
    await installed.catch(() => {});
    return { installed, cached, fetched };
};

test('the PWA worker caches faust-pwa.js, which the page cannot start without', async () => {
    const { installed, cached } = await installWorker(dir);
    await installed;
    assert.ok(cached.includes('./faust-pwa.js'), cached.join(', '));
    for (const file of cached)
        assert.ok(fs.existsSync(path.join(dir, file)), `cached ${file} does not exist`);
});

test('the PWA worker does not install when faust-pwa.js fails to load', async () => {
    const { installed } = await installWorker(dir, ['./faust-pwa.js']);
    await assert.rejects(installed);
});

test('the standalone worker neither caches nor asks for faust-pwa.js', async () => {
    const { installed, cached, fetched } = await installWorker(standaloneDir, [
        './faust-pwa.js'
    ]);
    await installed;
    assert.ok(!fetched.includes('./faust-pwa.js'), fetched.join(', '));
    assert.ok(cached.length > 0, 'nothing cached');
    for (const file of cached)
        assert.ok(
            fs.existsSync(path.join(standaloneDir, file)),
            `cached ${file} does not exist`
        );
});
