import { describe, it, expect } from 'vitest';
import { detectPitch } from '../audio/PitchDetector';

const SAMPLE_RATE = 44100;

function sine(freqHz: number, durationSec: number, sampleRate = SAMPLE_RATE): Float32Array {
    const n = Math.floor(durationSec * sampleRate);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    }
    return out;
}

/** A quick, brutal attack transient followed by a steady tone — like a plucked/struck note. */
function pluckedTone(freqHz: number, durationSec: number, sampleRate = SAMPLE_RATE): Float32Array {
    const n = Math.floor(durationSec * sampleRate);
    const out = new Float32Array(n);
    const attackSamples = Math.floor(sampleRate * 0.002);
    for (let i = 0; i < n; i++) {
        const envelope = i < attackSamples ? 1 : Math.exp(-(i - attackSamples) / (sampleRate * 0.3));
        // A couple of harmonics on top of the fundamental, like a real plucked string.
        const s =
            Math.sin((2 * Math.PI * freqHz * i) / sampleRate) +
            0.3 * Math.sin((2 * Math.PI * freqHz * 2 * i) / sampleRate) +
            0.1 * Math.sin((2 * Math.PI * freqHz * 3 * i) / sampleRate);
        out[i] = s * envelope * 0.5;
    }
    return out;
}

function whiteNoise(durationSec: number, sampleRate = SAMPLE_RATE): Float32Array {
    const n = Math.floor(durationSec * sampleRate);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.random() * 2 - 1;
    return out;
}

describe('detectPitch', () => {
    it('detects A4 (440 Hz) within a few cents', () => {
        const result = detectPitch(sine(440, 0.3), SAMPLE_RATE);
        expect(result).not.toBeNull();
        expect(result!.midiNote).toBe(69); // A4
        expect(Math.abs(result!.centsOffset)).toBeLessThan(10);
    });

    it('detects C4 (261.63 Hz, middle C)', () => {
        const result = detectPitch(sine(261.63, 0.3), SAMPLE_RATE);
        expect(result).not.toBeNull();
        expect(result!.midiNote).toBe(60);
    });

    it('detects a low bass note without an octave error', () => {
        // 55 Hz = A1. Octave errors are exactly the failure mode YIN's cumulative-mean
        // normalisation exists to prevent — this is the case most likely to trip up plain
        // autocorrelation (locking onto 110 Hz or 27.5 Hz instead).
        const result = detectPitch(sine(55, 0.4), SAMPLE_RATE);
        expect(result).not.toBeNull();
        expect(result!.midiNote).toBe(33); // A1
    });

    it('detects a high note', () => {
        const result = detectPitch(sine(880, 0.2), SAMPLE_RATE); // A5
        expect(result).not.toBeNull();
        expect(result!.midiNote).toBe(81);
    });

    it('handles a realistic plucked-note envelope with harmonics', () => {
        const result = detectPitch(pluckedTone(330, 0.5), SAMPLE_RATE); // E4
        expect(result).not.toBeNull();
        expect(result!.midiNote).toBe(64);
    });

    it('reports high confidence for a clean tone', () => {
        const result = detectPitch(sine(440, 0.3), SAMPLE_RATE);
        expect(result!.confidence).toBeGreaterThan(0.8);
    });

    it('returns null for white noise rather than a false pitch', () => {
        const result = detectPitch(whiteNoise(0.3), SAMPLE_RATE);
        expect(result).toBeNull();
    });

    it('returns null for silence', () => {
        const result = detectPitch(new Float32Array(SAMPLE_RATE * 0.2), SAMPLE_RATE);
        expect(result).toBeNull();
    });

    it('returns null for a signal too short to analyse', () => {
        const result = detectPitch(sine(440, 0.001), SAMPLE_RATE);
        expect(result).toBeNull();
    });

    it('works at a different sample rate (e.g. a 48kHz recording)', () => {
        const result = detectPitch(sine(440, 0.3, 48000), 48000);
        expect(result).not.toBeNull();
        expect(result!.midiNote).toBe(69);
    });

    it('is consistent across octaves for the same pitch class', () => {
        const c3 = detectPitch(sine(130.81, 0.3), SAMPLE_RATE);
        const c4 = detectPitch(sine(261.63, 0.3), SAMPLE_RATE);
        const c5 = detectPitch(sine(523.25, 0.3), SAMPLE_RATE);
        expect(c3!.midiNote).toBe(48);
        expect(c4!.midiNote).toBe(60);
        expect(c5!.midiNote).toBe(72);
    });
});
