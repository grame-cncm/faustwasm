import factoryFn from '../libfaust-wasm/libfaust-wasm.cjs';
import wasmBinary from '../libfaust-wasm/libfaust-wasm.wasm';
import dataBinary from '../libfaust-wasm/libfaust-wasm.data';
import instantiateFaustModuleFromData, {
    FaustModuleFile,
    FaustModuleFiles
} from './loadFaustModule';
import type { FaustModule, FaustModuleFactory } from './types';

export const FaustModuleFactoryFn = factoryFn;
export const FaustModuleFactoryWasm = wasmBinary;
export const FaustModuleFactoryData = dataBinary;

/** Whether the second argument is `{ wasm, data }` rather than the data file. */
const isFiles = (
    arg: FaustModuleFile | Partial<FaustModuleFiles> | undefined
): arg is Partial<FaustModuleFiles> =>
    !!arg &&
    typeof arg === 'object' &&
    !ArrayBuffer.isView(arg) &&
    ('wasm' in arg || 'data' in arg);

/**
 * Instantiate `FaustModule` using bundled binaries. Module constructor and files can be overriden,
 * either as `{ wasm, data }` like the `instantiateFaustModule` of the unbundled package, or as
 * positional `data` then `wasm`.
 */
function instantiateFaustModule(
    FaustModuleFactoryIn?: FaustModuleFactory,
    files?: Partial<FaustModuleFiles>
): Promise<FaustModule>;
function instantiateFaustModule(
    FaustModuleFactoryIn?: FaustModuleFactory,
    dataBinaryIn?: FaustModuleFile,
    wasmBinaryIn?: FaustModuleFile
): Promise<FaustModule>;
function instantiateFaustModule(
    FaustModuleFactoryIn: FaustModuleFactory = factoryFn,
    dataOrFiles: FaustModuleFile | Partial<FaustModuleFiles> = dataBinary,
    wasmBinaryIn: FaustModuleFile = wasmBinary
) {
    const files = isFiles(dataOrFiles)
        ? dataOrFiles
        : { data: dataOrFiles, wasm: wasmBinaryIn };
    return instantiateFaustModuleFromData(FaustModuleFactoryIn, {
        wasm: files.wasm ?? wasmBinary,
        data: files.data ?? dataBinary
    });
}

export default instantiateFaustModule;
