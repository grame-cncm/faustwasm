/**
 * What `npm publish` would ship from assets/max: the `files` list of
 * package.json takes the whole folder, and the root .gitignore does not
 * apply inside it, so what a user generates next to the Max examples (the
 * phones' remote control in app/, a patch copy with their address and
 * certificate paths) would be published unless assets/max/.npmignore keeps
 * it out. faust-remote-v8.js, ignored by git too, is built for the package
 * and must be shipped.
 *
 * Sentinel files are placed where a user's would be, for the time of the
 * check, and removed afterwards.
 *
 * The same goes the other way for two built files that git ignores, the ES
 * module form of libfaust-wasm.js and the shared AudioWorklet processor
 * module: only the `files` list ships them.
 *
 * And CHANGELOG.md, which npm does not ship on its own, unlike README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ROOT } from './runner.mjs';

const MAX = path.join(ROOT, 'assets', 'max');

/**
 * The paths `npm pack` would put in the package.
 *
 * Tried again when the listing fails on a file that vanished under it: the
 * other CLI tests run in parallel, and `instantiateFaustModuleFromFile` writes
 * its wrapper module into libfaust-wasm/ (libfaust-wasm.<unique>.mjs) and
 * deletes it once imported, which npm can see listed then fail to read.
 *
 * @returns {string[]}
 */
const packedFiles = () => {
    for (let attempt = 1; ; attempt += 1) {
        const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
            cwd: ROOT,
            encoding: 'utf8'
        });
        const transient = /ENOENT[^\n]*libfaust-wasm\.[\w-]+\.mjs/.test(result.stderr);
        if (result.status !== 0 && transient && attempt < 5) continue;
        assert.equal(result.status, 0, result.stderr);
        // An array up to npm 11, an object keyed by package name since npm 12.
        const [packed] = Object.values(JSON.parse(result.stdout));
        return packed.files.map((/** @type {{ path: string }} */ f) => f.path);
    }
};

test('the npm package ships the Max examples, not what a user makes next to them', { timeout: 60000 }, () => {
    const sentinels = [
        path.join(MAX, 'app', 'zz-package-test.txt'),
        path.join(MAX, 'params-app', 'zz-package-test.txt'),
        path.join(MAX, 'zz-package-test-local.maxpat')
    ];
    /** Folders made here, to remove afterwards (an existing app/ is the user's). */
    const made = [];
    try {
        for (const file of sentinels) {
            const dir = path.dirname(file);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir);
                made.push(dir);
            }
            fs.writeFileSync(file, 'not for the package\n');
        }
        const files = packedFiles();
        const max = files.filter((/** @type {string} */ f) => f.startsWith('assets/max/'));
        for (const file of sentinels)
            assert.ok(!files.includes(path.relative(ROOT, file)), `${path.relative(ROOT, file)} would be published`);
        assert.ok(!max.some((/** @type {string} */ f) => f.startsWith('assets/max/app/')), 'nothing of app/');
        for (const shipped of [
            'assets/max/faust-remote.js',
            'assets/max/faust-remote-v8.js',
            'assets/max/faust-json.js',
            'assets/max/faust-params.js',
            'assets/max/faust-remote-wasm-demo.maxpat',
            'assets/max/package.json'
        ])
            assert.ok(max.includes(shipped), `${shipped} is shipped`);
    } finally {
        for (const file of sentinels) fs.rmSync(file, { force: true });
        for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the npm package ships the files that load Faust without blob: URLs', { timeout: 60000 }, () => {
    // Both are built, and ignored by git: only the `files` list of
    // package.json puts them in the package, from disk
    for (const built of [
        'libfaust-wasm/libfaust-wasm.mjs',
        'dist/worklet/faust-processor.js',
        'dist/worklet/faust-fft-processor.js'
    ])
        assert.ok(fs.existsSync(path.join(ROOT, built)), `${built} has to have been built`);
    const files = packedFiles();
    for (const shipped of [
        'libfaust-wasm/libfaust-wasm.mjs',
        'libfaust-wasm/libfaust-wasm.d.mts',
        'libfaust-wasm/libfaust-wasm.wasm',
        'libfaust-wasm/libfaust-wasm.data',
        'dist/worklet/faust-processor.js',
        'dist/worklet/faust-fft-processor.js',
        'dist/worklet/faust-fft-processor.d.ts'
    ])
        assert.ok(files.includes(shipped), `${shipped} is shipped`);
});

test('the npm package ships the changelog', { timeout: 60000 }, () => {
    assert.ok(packedFiles().includes('CHANGELOG.md'), 'CHANGELOG.md is shipped');
});
