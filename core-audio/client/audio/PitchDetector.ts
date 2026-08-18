/**
 * Offline fundamental-frequency estimation for an uploaded sample, so the Sampler node can
 * guess a root note the way GarageBand's Quick Sampler does — drop a file in, it's already
 * playable and correctly pitched across the keyboard.
 *
 * Implements YIN (de Cheveigné & Kawahara, 2002) rather than plain autocorrelation. Plain
 * autocorrelation is prone to octave errors — picking a lag that's a clean multiple of the
 * true period, since a period at 2x also autocorrelates well. YIN's cumulative-mean
 * normalisation step exists specifically to suppress that: it's the difference between a
 * detector that's usually right and one that's right except when it silently reports an
 * octave off (which would mis-pitch the whole keyboard with no obvious symptom).
 *
 * This runs once, offline, on upload — not in the real-time audio path — so there's no
 * pressure to cut corners for speed. The input is downsampled first purely to keep an
 * already-fast operation faster; it isn't needed for correctness.
 */

export interface PitchEstimate {
    frequencyHz: number;
    /** Rounded to the nearest semitone. */
    midiNote: number;
    /** How many cents the detected frequency was off from that semitone (-50..50). */
    centsOffset: number;
    /** 0..1, derived from YIN's own dip depth — lower is more confident. */
    confidence: number;
}

const MIN_FREQUENCY_HZ = 40; // low B0-ish; below this the analysis window gets unwieldy
const MAX_FREQUENCY_HZ = 2000; // covers essentially every acoustic/electric instrument fundamental
const ANALYSIS_SAMPLE_RATE = 8000; // downsampled target; plenty above 2x MAX_FREQUENCY_HZ
const YIN_THRESHOLD = 0.15; // standard YIN absolute threshold (de Cheveigné & Kawahara use 0.10-0.15)

function midiFromFrequency(freqHz: number): { midiNote: number; centsOffset: number } {
    const midiExact = 69 + 12 * Math.log2(freqHz / 440);
    const midiNote = Math.round(midiExact);
    const centsOffset = Math.round((midiExact - midiNote) * 100);
    return { midiNote: Math.max(0, Math.min(127, midiNote)), centsOffset };
}

/** Crude decimation (no anti-alias filter) — fine here since we only care about content far
 * below the downsampled Nyquist, well clear of anything aliasing would fold down into it. */
function downsample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (toRate >= fromRate) return samples;
    const ratio = fromRate / toRate;
    const outLength = Math.floor(samples.length / ratio);
    const out = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) {
        out[i] = samples[Math.floor(i * ratio)];
    }
    return out;
}

/** Peak absolute sample index — used to skip past the initial transient before analysing. */
function findPeakIndex(samples: Float32Array): number {
    let peakIdx = 0;
    let peakVal = 0;
    for (let i = 0; i < samples.length; i++) {
        const v = Math.abs(samples[i]);
        if (v > peakVal) {
            peakVal = v;
            peakIdx = i;
        }
    }
    return peakIdx;
}

/**
 * YIN's cumulative mean normalized difference function, and the absolute-threshold search
 * for the first confident dip, combined into one pass over lags.
 *
 * Returns the lag (in samples, sub-sample-refined via parabolic interpolation) and the dip
 * depth at that lag (lower = more periodic = more confident), or null if nothing in the
 * searched lag range ever dipped below the threshold — a sign the input isn't very
 * pitched (percussive/noisy), and the caller should fall back to a default root rather than
 * trust a guess.
 */
function yinEstimateLag(
    frame: Float32Array,
    minLag: number,
    maxLag: number,
): { lag: number; dip: number } | null {
    const diff = new Float32Array(maxLag + 1);
    // Difference function: d(tau) = sum (x[j] - x[j+tau])^2
    for (let tau = 1; tau <= maxLag; tau++) {
        let sum = 0;
        const limit = frame.length - maxLag;
        for (let j = 0; j < limit; j++) {
            const delta = frame[j] - frame[j + tau];
            sum += delta * delta;
        }
        diff[tau] = sum;
    }

    // Cumulative mean normalized difference: d'(0) = 1 by definition.
    const cmnd = new Float32Array(maxLag + 1);
    cmnd[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
        runningSum += diff[tau];
        cmnd[tau] = runningSum === 0 ? 1 : (diff[tau] * tau) / runningSum;
    }

    // Absolute threshold: first lag (past minLag) where cmnd dips below the threshold and
    // is a local minimum — walking past shallower earlier minima that plain "first dip
    // under threshold" would otherwise stop at is what avoids the classic octave error.
    let bestLag = -1;
    for (let tau = minLag; tau <= maxLag; tau++) {
        if (cmnd[tau] >= YIN_THRESHOLD) continue;
        let localTau = tau;
        while (localTau + 1 <= maxLag && cmnd[localTau + 1] < cmnd[localTau]) {
            localTau++;
        }
        bestLag = localTau;
        break;
    }
    if (bestLag < 0) return null;

    // Parabolic interpolation around bestLag for sub-sample precision.
    let refined = bestLag;
    if (bestLag > 0 && bestLag < maxLag) {
        const s0 = cmnd[bestLag - 1];
        const s1 = cmnd[bestLag];
        const s2 = cmnd[bestLag + 1];
        const denom = 2 * (2 * s1 - s2 - s0);
        if (Math.abs(denom) > 1e-9) {
            refined = bestLag + (s2 - s0) / denom;
        }
    }

    return { lag: refined, dip: cmnd[bestLag] };
}

/**
 * Estimate the fundamental pitch of a mono sample. Returns null when the signal doesn't
 * look pitched enough to trust (e.g. a drum hit) — callers should fall back to a sensible
 * default root (C4) rather than mis-map the keyboard from a bad guess.
 */
export function detectPitch(samples: Float32Array, sampleRate: number): PitchEstimate | null {
    if (samples.length < 32) return null;

    const analysis = downsample(samples, sampleRate, ANALYSIS_SAMPLE_RATE);
    const analysisRate = Math.min(sampleRate, ANALYSIS_SAMPLE_RATE);

    const minLag = Math.floor(analysisRate / MAX_FREQUENCY_HZ);
    const maxLag = Math.ceil(analysisRate / MIN_FREQUENCY_HZ);
    // Need at least maxLag samples of margin past the analysis window for the difference
    // function's j+tau lookups.
    const frameLength = maxLag * 2;
    if (analysis.length < frameLength + minLag) return null;

    // Skip the attack transient: start a few milliseconds after the peak, where the tone is
    // more likely to be in its steady state rather than still an inharmonic click/thump.
    const peakIdx = findPeakIndex(analysis);
    const skipSamples = Math.floor(analysisRate * 0.005);
    let start = peakIdx + skipSamples;
    if (start + frameLength > analysis.length) {
        start = Math.max(0, analysis.length - frameLength);
    }
    const frame = analysis.subarray(start, start + frameLength);

    const result = yinEstimateLag(frame, minLag, maxLag);
    if (!result) return null;

    const frequencyHz = analysisRate / result.lag;
    if (!isFinite(frequencyHz) || frequencyHz < MIN_FREQUENCY_HZ || frequencyHz > MAX_FREQUENCY_HZ) {
        return null;
    }

    const { midiNote, centsOffset } = midiFromFrequency(frequencyHz);
    return {
        frequencyHz,
        midiNote,
        centsOffset,
        confidence: Math.max(0, Math.min(1, 1 - result.dip)),
    };
}
