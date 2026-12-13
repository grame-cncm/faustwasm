//@ts-check
/**
 * Writes `libfaust-wasm/libfaust-wasm.mjs`, the ES module form of
 * `libfaust-wasm.js`.
 *
 * Emscripten builds `libfaust-wasm.js` as a classic script: it declares
 * `var FaustModule` and ends on a CommonJS/AMD tail, with no `export`. Loading
 * it in a page therefore takes either a `<script>` tag and a global, or what
 * `instantiateFaustModuleFromFile` does -- append `export default FaustModule`
 * and import the result from a `blob:` URL, which a Content Security Policy
 * without `blob:` in `script-src` refuses. A bundler cannot import it either
 * without a plugin that patches it.
 *
 * The module written here is that same code with the tail replaced by
 * `export default FaustModule`, so that `import FaustModule from
 * '@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs'` works in a bundler, in a
 * module script and in Node, for `instantiateFaustModule`. The tail goes rather
 * than stays: harmless in a browser, it is a write to `module.exports` that
 * webpack refuses at run time in an ES module.
 *
 * Under Node, emscripten's loader calls CommonJS's `require` and reads
 * `__dirname`. The prelude defines them with `process.getBuiltinModule` (Node
 * 20.16, 22.3) rather than with an `import` of `module`, which a browser
 * bundler would try to resolve.
 *
 * Gitignored and rebuilt by `npm run build-esm`, so that it always follows the
 * `libfaust-wasm.js` next to it; `npm publish` ships it from disk, like dist/.
 * Written atomically, and only when its content changes.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const inFile = path.join(__dirname, 'libfaust-wasm/libfaust-wasm.js');
const outFile = path.join(__dirname, 'libfaust-wasm/libfaust-wasm.mjs');

const source = fs.readFileSync(inFile, 'utf8');

const fail = (/** @type {string} */ message) => {
    throw new Error(`build-libfaust-esm.js: ${message} in ${inFile}`);
};

const header = `// Built from libfaust-wasm.js by build-libfaust-esm.js (npm run build-esm):
// its ES module form, for instantiateFaustModule. Do not edit.
`;

/** CommonJS's `require` and `__dirname`, which emscripten's loader uses under Node. */
const prelude = `var require, __dirname, __filename;
if (globalThis.process?.versions?.node && globalThis.process.type != "renderer") {
    const builtin = globalThis.process.getBuiltinModule;
    if (typeof builtin === "function") {
        require = builtin("module").createRequire(import.meta.url);
        __filename = builtin("url").fileURLToPath(import.meta.url);
        __dirname = builtin("path").dirname(__filename);
    } else {
        require = () => {
            throw new Error("libfaust-wasm.mjs needs Node 20.16 or later; use instantiateFaustModuleFromFile with older versions");
        };
    }
}
`;

let content;
if (/^\s*export\s+default\b/m.test(source)) {
    // Built as an ES module already (emcc -sEXPORT_ES6), which then finds
    // `require` by itself under Node: nothing to change
    content = header + source;
} else {
    // `var FaustModule = (` for older emcc, `var FaustModule=(` for emcc 5.x
    const name = source.match(/^\s*var (\w+)\s*=\s*\(/)?.[1];
    if (!name) fail('no `var <name> = (` to export');
    // The CommonJS/AMD tail: the last `if (typeof exports ...` of the file,
    // with nothing after it but the `define` call it ends on
    const heads = [
        ...source.matchAll(
            /if\s*\(\s*typeof exports\s*===?\s*["']object["']\s*&&\s*typeof module\s*===?\s*["']object["']/g
        )
    ];
    const head = heads[heads.length - 1];
    if (!head || head.index === undefined) fail('no CommonJS tail');
    const tail = source.slice(/** @type {number} */ (head?.index));
    if (!/define\s*\(\s*\[\s*\]\s*,[^;]*\)\s*;?\s*$/.test(tail))
        fail('a CommonJS tail followed by more code');
    const body = `${source.slice(0, head?.index).trimEnd()}\nexport default ${name};\n`;
    content = header + prelude + body;
}

const previous = fs.existsSync(outFile)
    ? fs.readFileSync(outFile, 'utf8')
    : null;
if (previous !== content) {
    const tmp = `${outFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, outFile);
}
