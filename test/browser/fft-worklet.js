/**
 * The module an application writes for `createFFTNode`'s `workletURL`: the
 * shared FFT processor of the package, registered with the application's FFT.
 * Relative imports, so that it loads from the test server and from disk alike.
 */
import { registerFaustFFTProcessor } from '../../dist/worklet/faust-fft-processor.js';
import FFTUtils from './fft-utils.js';

registerFaustFFTProcessor(FFTUtils);
