/**
 * Faust in a real browser under a Content Security Policy without `blob:`.
 *
 *   npm run test-browser                       # Google Chrome, headless
 *   npm run test-browser -- --browser firefox  # Firefox, headless
 *   npm run test-browser -- --browser safari   # Safari (macOS), in a window
 *   npm run test-browser -- --browser chrome --executable /path/to/chromium
 *
 * Serves test/browser/no-blob.html with
 *
 *   Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'
 *
 * plus the files it needs from this repository, opens it in a browser, and
 * waits for the page to post its results (see no-blob.js): libfaust loaded by
 * `instantiateFaustModule` from `libfaust-wasm.mjs`, then a mono and a poly
 * program rendered through AudioWorklet nodes of the shared processor module
 * (`createNode` with `workletURL`) in an OfflineAudioContext, sample for
 * sample against `FaustOfflineProcessor`. The two `blob:` paths of the package
 * must be refused by the same policy, or it was not in force.
 *
 * The browser is launched as a plain program, with the page's URL: nothing is
 * driven, so no Playwright or Puppeteer is needed, only an installed browser.
 * Chrome and Firefox run headless in a profile of their own, removed
 * afterwards. Safari has no headless mode: `open -g` loads the page in a tab
 * of the running Safari, which stays open.
 */
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TIMEOUT_MS = 120_000;

const CSP = "script-src 'self' 'wasm-unsafe-eval'";

const argument = (/** @type {string} */ name) => {
    const at = process.argv.indexOf(name);
    return at === -1 ? undefined : process.argv[at + 1];
};
const browserName = argument('--browser') ?? 'chrome';

/** Where each browser usually is, first found wins. */
const CANDIDATES = {
    chrome: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        'google-chrome',
        'google-chrome-stable',
        'chromium',
        'chromium-browser'
    ],
    firefox: ['/Applications/Firefox.app/Contents/MacOS/firefox', 'firefox']
};

/** @param {string} command */
const onPath = (command) =>
    spawnSync('which', [command], { encoding: 'utf8' }).status === 0;

/** @param {'chrome' | 'firefox'} name */
const findBrowser = (name) => {
    const given = argument('--executable');
    if (given) return given;
    const found = CANDIDATES[name].find((candidate) =>
        candidate.startsWith('/') ? existsSync(candidate) : onPath(candidate)
    );
    if (!found) {
        // Before anything was started, so nothing to clean up
        console.error(
            `no ${name} found (looked for ${CANDIDATES[name].join(', ')}): ` +
                'give one with --executable'
        );
        process.exit(1);
    }
    return found;
};

/** The files the page may load, by URL prefix, and their content types. */
const SERVED = [
    '/dist/esm/',
    '/dist/worklet/',
    '/libfaust-wasm/',
    '/test/browser/'
];
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.map': 'application/json',
    '.wasm': 'application/wasm',
    '.data': 'application/octet-stream'
};

/** @type {(result: any) => void} */
let received = () => {};
const result = new Promise((resolve) => {
    received = resolve;
});

const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/result') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
            res.writeHead(204).end();
            received(JSON.parse(body));
        });
        return;
    }
    const pathname =
        url.pathname === '/' ? '/test/browser/no-blob.html' : url.pathname;
    const file = normalize(join(ROOT, pathname));
    if (
        !SERVED.some((prefix) => pathname.startsWith(prefix)) ||
        !file.startsWith(ROOT + sep) ||
        !existsSync(file)
    ) {
        res.writeHead(404).end();
        return;
    }
    res.writeHead(200, {
        'content-type':
            TYPES[/** @type {keyof typeof TYPES} */ (extname(file))] ??
            'application/octet-stream',
        // On every response: the document's is the one in force, and a
        // worklet inherits it
        'content-security-policy': CSP,
        'cache-control': 'no-store'
    }).end(readFileSync(file));
});
await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(undefined))
);
const address = /** @type {import('node:net').AddressInfo} */ (
    server.address()
);
const page = `http://127.0.0.1:${address.port}/`;

/** @type {import('node:child_process').ChildProcess | null} */
let child = null;
/** @type {string | null} */
let profile = null;
if (browserName === 'chrome' || browserName === 'firefox') {
    const executable = findBrowser(browserName);
    profile = mkdtempSync(join(tmpdir(), `faustwasm-${browserName}-`));
    const args =
        browserName === 'chrome'
            ? [
                  '--headless=new',
                  '--no-first-run',
                  '--no-default-browser-check',
                  `--user-data-dir=${profile}`,
                  page
              ]
            : ['--headless', '--no-remote', '--profile', profile, page];
    console.log(`${executable} ${args.join(' ')}`);
    child = spawn(executable, args, { stdio: 'ignore' });
    child.on('error', (error) => void fail(`${executable}: ${error.message}`));
} else if (browserName === 'safari') {
    console.log(`open -g -a Safari ${page}`);
    const opened = spawnSync('open', ['-g', '-a', 'Safari', page]);
    if (opened.status !== 0) await fail('Safari did not open');
} else {
    await fail(`unknown browser ${browserName}: chrome, firefox or safari`);
}

const timer = setTimeout(
    () => void fail(`no result from the page after ${TIMEOUT_MS / 1000} s`),
    TIMEOUT_MS
);
const outcome = await result;
clearTimeout(timer);
await cleanup();

console.log(`${outcome.userAgent}\n${CSP}\n`);
let failed = !!outcome.error;
for (const { name, ok, detail } of outcome.checks) {
    console.log(
        `  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`
    );
    if (!ok) failed = true;
}
if (outcome.violations.length) {
    console.log('\n  refused by the policy, as expected of the blob paths:');
    for (const violation of outcome.violations) console.log(`    ${violation}`);
}
if (outcome.error) console.log(`\n  the page failed: ${outcome.error}`);
process.exit(failed ? 1 : 0);

/** Stop the browser, then remove its profile, which it writes until it exits. */
async function cleanup() {
    server.close();
    if (child && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child?.once('exit', resolve));
        child.kill();
        await Promise.race([
            exited,
            new Promise((resolve) => setTimeout(resolve, 10_000))
        ]);
    }
    if (profile) {
        try {
            rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
        } catch {
            console.warn(`left ${profile}`);
        }
    }
}

/** @param {string} message */
async function fail(message) {
    console.error(message);
    await cleanup();
    process.exit(1);
}
