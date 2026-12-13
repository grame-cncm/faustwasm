/**
 * An `FFTUtils` for the tests of `createFFTNode`, in the layout of KissFFT's
 * real FFT (`test/web/fft.html`): the forward transform gives `size + 2`
 * values, real and imaginary parts interleaved from bin 0 to bin `size / 2`,
 * and neither direction is scaled.
 *
 * A plain DFT, quadratic in the size: slow, but a few lines, exact enough to
 * reconstruct a signal, and with nothing outside the class body, since the
 * `blob:` route of `createFFTNode` sends it as its source text. The shared
 * route imports it instead (`fft-worklet.js`), so both run the same code.
 *
 * The one window function is the periodic Hann window, whose squares add up
 * to a constant at an overlap of 4: with it a sine centred on a bin occupies
 * exactly three bins, and the program's brick-wall filter of the browser test
 * keeps or removes it whole.
 */
export default class FFTUtils {
    static windowFunctions = [
        (i, N) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)
    ];

    static getFFT = async () =>
        class {
            constructor(size) {
                this.size = size;
                this.input = new Float32Array(size);
                this.spectrum = new Float32Array(size + 2);
                this.output = new Float32Array(size);
                this.cos = new Float64Array(size);
                this.sin = new Float64Array(size);
                for (let n = 0; n < size; n++) {
                    this.cos[n] = Math.cos((2 * Math.PI * n) / size);
                    this.sin[n] = Math.sin((2 * Math.PI * n) / size);
                }
            }
            forward(arr) {
                if (typeof arr === 'function') arr(this.input);
                else this.input.set(arr);
                const { size, input, spectrum } = this;
                for (let k = 0; k <= size / 2; k++) {
                    let re = 0;
                    let im = 0;
                    for (let n = 0; n < size; n++) {
                        const t = (k * n) % size;
                        re += input[n] * this.cos[t];
                        im -= input[n] * this.sin[t];
                    }
                    spectrum[2 * k] = re;
                    spectrum[2 * k + 1] = im;
                }
                return spectrum;
            }
            inverse(arr) {
                if (typeof arr === 'function') arr(this.spectrum);
                else this.spectrum.set(arr);
                const { size, spectrum, output } = this;
                const half = size / 2;
                for (let n = 0; n < size; n++) {
                    let sum = spectrum[0] + spectrum[size] * (n % 2 ? -1 : 1);
                    for (let k = 1; k < half; k++) {
                        const t = (k * n) % size;
                        sum +=
                            2 *
                            (spectrum[2 * k] * this.cos[t] -
                                spectrum[2 * k + 1] * this.sin[t]);
                    }
                    output[n] = sum;
                }
                return output;
            }
            dispose() {}
        };

    static fftToSignal = (f, r, i, b) => {
        const fftSize = f.length - 2;
        const len = fftSize / 2 + 1;
        const invFFTSize = 1 / fftSize;
        for (let j = 0; j < len; j++) {
            r[j] = f[2 * j] * invFFTSize;
            if (i) i[j] = f[2 * j + 1] * invFFTSize;
            if (b) b[j] = j;
        }
    };

    static signalToFFT = (r, i, f) => {
        for (let j = 0; j < r.length; j++) {
            f[2 * j] = r[j];
            f[2 * j + 1] = i[j];
        }
    };

    static signalToNoFFT = (r, i, f) => {
        f.set(r.subarray(1, r.length));
        f.set(i.subarray(0, i.length - 1), r.length - 1);
    };
}
