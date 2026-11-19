/* tslint:disable */
/* eslint-disable */

/**
 * Saturation/overdrive: boost the signal (`drive`), run it through the same soft clipper
 * the synth already uses to tame its mix (A5), then normalise back down (`output`) so
 * cranking drive doesn't just get progressively louder — it gets progressively more
 * saturated at a controllable level.
 */
export class DistortionNode {
    free(): void;
    [Symbol.dispose](): void;
    constructor(sample_rate: number);
    process(input: Float32Array, output: Float32Array): void;
    drive: number;
    output: number;
}

/**
 * A single smoothed multiplier on an audio signal. Deliberately the simplest possible
 * node — no shaping, no state beyond the smoother — so it is cheap to insert anywhere a
 * patch needs a level trim or a mult point for a modulated gain.
 */
export class GainNode {
    free(): void;
    [Symbol.dispose](): void;
    constructor(sample_rate: number);
    process(input: Float32Array, output: Float32Array): void;
    gain: number;
}

export class LfoNode {
    free(): void;
    [Symbol.dispose](): void;
    constructor(sample_rate: number);
    next_value(block_samples: number, bpm: number): number;
    set_params(beats_per_cycle: number, waveform_index: number, phase_offset: number): void;
}

export class MidiTransposeNode {
    free(): void;
    [Symbol.dispose](): void;
    constructor();
    set_params(semitones: number, clamp_low: number, clamp_high: number, pass_through_non_note: boolean): void;
    transform(status: number, data1: number, data2: number): Uint8Array;
}

export class OscillatorNode {
    free(): void;
    [Symbol.dispose](): void;
    constructor(sample_rate: number);
    process(output: Float32Array): void;
    set_waveform(waveform: number): void;
    amplitude: number;
    frequency: number;
}

export class ReverbNode {
    free(): void;
    [Symbol.dispose](): void;
    constructor(sample_rate: number);
    process(input: Float32Array, output: Float32Array): void;
    /**
     * Peak absolute value still circulating in the delay line. The worklet uses this to
     * decide when a disconnected reverb has finished ringing and can be dropped, so a
     * tail decays naturally instead of being cut off mid-air.
     */
    tail_peak(): number;
    feedback: number;
    wet_mix: number;
}

export class SamplerNode {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Append one zone. The main thread calls `clear_zones` then `add_zone` once per zone
     * whenever the sampler's loaded sample(s) — or a zone's crop/loop settings — change;
     * infrequent enough (upload, preset load, dragging a crop handle) that there's no need
     * for an incremental diff API.
     *
     * `start_frac`/`end_frac` are fractions (0..1) of `pcm`'s length marking the playback
     * region — the UI's crop handles. `loop_enabled` repeats that region for as long as the
     * note is held instead of playing it once.
     */
    add_zone(pcm: Float32Array, sample_rate: number, root_midi: number, low_midi: number, high_midi: number, start_frac: number, end_frac: number, loop_enabled: boolean): void;
    all_notes_off(): void;
    /**
     * Drop every loaded zone. Also force-silences every voice: a voice holding a
     * `zone_index` into a zone list that's about to shrink out from under it would
     * otherwise index out of bounds the next time `process` runs. This only happens at
     * edit time (loading a new sample while something was still ringing) — a hard cut
     * here is an acceptable trade for not risking a panic.
     */
    clear_zones(): void;
    is_active(): boolean;
    constructor(sample_rate: number);
    note_off(note: number): void;
    note_on(note: number, velocity: number): void;
    process(output: Float32Array): void;
    set_adsr(attack: number, decay: number, sustain: number, release: number): void;
    set_filter(cutoff_hz: number, resonance: number): void;
    set_gain(gain: number): void;
    set_max_voices(max: number): void;
    /**
     * Present so the worklet's generic MIDI-dispatch code (shared with SynthNode via
     * structural typing) can treat both instruments the same way.
     */
    sustain_pedal(_down: boolean): void;
}

export class SynthNode {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * True while any voice is still producing signal. The worklet uses this to know when
     * a synth has gone quiet, so a removed node's release tail can ring out before the
     * instance is dropped.
     */
    is_active(): boolean;
    constructor(sample_rate: number);
    note_off(note: number): void;
    note_on(note: number, velocity: number): void;
    process(output: Float32Array): void;
    set_adsr(attack: number, decay: number, sustain: number, release: number): void;
    /**
     * `cutoff_hz`: lowpass corner frequency. `resonance`: 0..1, mapped internally via
     * `resonance_to_q` — see that function for why it isn't linear.
     */
    set_filter(cutoff_hz: number, resonance: number): void;
    set_gain(gain: number): void;
    set_glide(time_ms: number): void;
    set_max_voices(max: number): void;
    set_waveform(waveform: number): void;
    sustain_pedal(down: boolean): void;
}

export enum Waveform {
    Sine = 0,
    Square = 1,
    Sawtooth = 2,
    Triangle = 3,
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_distortionnode_free: (a: number, b: number) => void;
    readonly distortionnode_new: (a: number) => number;
    readonly distortionnode_set_drive: (a: number, b: number) => void;
    readonly distortionnode_drive: (a: number) => number;
    readonly distortionnode_set_output: (a: number, b: number) => void;
    readonly distortionnode_output: (a: number) => number;
    readonly distortionnode_process: (a: number, b: number, c: number, d: number, e: number, f: any) => void;
    readonly __wbg_gainnode_free: (a: number, b: number) => void;
    readonly gainnode_new: (a: number) => number;
    readonly gainnode_set_gain: (a: number, b: number) => void;
    readonly gainnode_process: (a: number, b: number, c: number, d: number, e: number, f: any) => void;
    readonly __wbg_oscillatornode_free: (a: number, b: number) => void;
    readonly oscillatornode_new: (a: number) => number;
    readonly oscillatornode_set_frequency: (a: number, b: number) => void;
    readonly oscillatornode_set_waveform: (a: number, b: number) => void;
    readonly oscillatornode_process: (a: number, b: number, c: number, d: any) => void;
    readonly __wbg_reverbnode_free: (a: number, b: number) => void;
    readonly reverbnode_new: (a: number) => number;
    readonly reverbnode_set_feedback: (a: number, b: number) => void;
    readonly reverbnode_feedback: (a: number) => number;
    readonly reverbnode_set_wet_mix: (a: number, b: number) => void;
    readonly reverbnode_wet_mix: (a: number) => number;
    readonly reverbnode_tail_peak: (a: number) => number;
    readonly reverbnode_process: (a: number, b: number, c: number, d: number, e: number, f: any) => void;
    readonly __wbg_samplernode_free: (a: number, b: number) => void;
    readonly samplernode_new: (a: number) => number;
    readonly samplernode_clear_zones: (a: number) => void;
    readonly samplernode_add_zone: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly samplernode_note_on: (a: number, b: number, c: number) => void;
    readonly samplernode_note_off: (a: number, b: number) => void;
    readonly samplernode_sustain_pedal: (a: number, b: number) => void;
    readonly samplernode_all_notes_off: (a: number) => void;
    readonly samplernode_set_adsr: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly samplernode_set_gain: (a: number, b: number) => void;
    readonly samplernode_set_max_voices: (a: number, b: number) => void;
    readonly samplernode_set_filter: (a: number, b: number, c: number) => void;
    readonly samplernode_is_active: (a: number) => number;
    readonly samplernode_process: (a: number, b: number, c: number, d: any) => void;
    readonly __wbg_synthnode_free: (a: number, b: number) => void;
    readonly synthnode_new: (a: number) => number;
    readonly synthnode_note_on: (a: number, b: number, c: number) => void;
    readonly synthnode_note_off: (a: number, b: number) => void;
    readonly synthnode_sustain_pedal: (a: number, b: number) => void;
    readonly synthnode_set_waveform: (a: number, b: number) => void;
    readonly synthnode_set_adsr: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly synthnode_set_glide: (a: number, b: number) => void;
    readonly synthnode_set_gain: (a: number, b: number) => void;
    readonly synthnode_set_filter: (a: number, b: number, c: number) => void;
    readonly synthnode_set_max_voices: (a: number, b: number) => void;
    readonly synthnode_is_active: (a: number) => number;
    readonly synthnode_process: (a: number, b: number, c: number, d: any) => void;
    readonly __wbg_miditransposenode_free: (a: number, b: number) => void;
    readonly miditransposenode_new: () => number;
    readonly miditransposenode_set_params: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly miditransposenode_transform: (a: number, b: number, c: number, d: number) => [number, number];
    readonly __wbg_lfonode_free: (a: number, b: number) => void;
    readonly lfonode_new: (a: number) => number;
    readonly lfonode_set_params: (a: number, b: number, c: number, d: number) => void;
    readonly lfonode_next_value: (a: number, b: number, c: number) => number;
    readonly oscillatornode_set_amplitude: (a: number, b: number) => void;
    readonly gainnode_gain: (a: number) => number;
    readonly oscillatornode_frequency: (a: number) => number;
    readonly oscillatornode_amplitude: (a: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
