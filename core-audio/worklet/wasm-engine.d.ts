/**
 * Type declarations for the Rust/wasm-bindgen audio engine nodes.
 *
 * These mirror the `#[wasm_bindgen]` exports in core-audio/wasm/src/nodes/*.rs.
 * If you add/change a wasm_bindgen method in Rust, update this file to match.
 */

/** Frees the WASM-allocated memory backing this instance. */
interface WasmFreeable {
    free?(): void;
}

/**
 * Shared shape for anything that responds to MIDI note events — currently SynthNode and
 * SamplerNode. Lets the worklet's MIDI dispatch and frame-accurate segment rendering
 * (_applySynthEvent, _processNoteInstanceInSegments) work on either without duplicating that
 * logic per instrument.
 */
interface WasmNoteInstrument extends WasmFreeable {
    note_on(note: number, velocity: number): void;
    note_off(note: number): void;
    all_notes_off?(): void;
    sustain_pedal(down: boolean): void;
    is_active?(): boolean;
    process(output: Float32Array): void;
}

// ---------------------------------------------------------------------------
// OscillatorNode
// ---------------------------------------------------------------------------
interface WasmOscillatorNode extends WasmFreeable {
    frequency: number;
    amplitude: number;
    set_waveform(waveform: number): void;
    process(output: Float32Array): void;
}

interface WasmOscillatorNodeConstructor {
    new(sampleRate: number): WasmOscillatorNode;
}

// ---------------------------------------------------------------------------
// ReverbNode
// ---------------------------------------------------------------------------
interface WasmReverbNode extends WasmFreeable {
    feedback: number;
    wet_mix: number;
    /** Peak still circulating in the delay line — lets the worklet wait out a tail. */
    tail_peak?(): number;
    process(input: Float32Array, output: Float32Array): void;
}

interface WasmReverbNodeConstructor {
    new(sampleRate: number): WasmReverbNode;
}

// ---------------------------------------------------------------------------
// SynthNode
// ---------------------------------------------------------------------------
interface WasmSynthNode extends WasmNoteInstrument {
    set_waveform(waveform: number): void;
    set_adsr(attack: number, decay: number, sustain: number, release: number): void;
    set_glide(timeMs: number): void;
    set_gain(gain: number): void;
    set_max_voices(max: number): void;
    /** cutoffHz: lowpass corner; resonance: 0..1 (mapped internally to Q). */
    set_filter?(cutoffHz: number, resonance: number): void;
}

interface WasmSynthNodeConstructor {
    new(sampleRate: number): WasmSynthNode;
}

// ---------------------------------------------------------------------------
// LfoNode
// ---------------------------------------------------------------------------
interface WasmLfoNode extends WasmFreeable {
    set_params(beatsPerCycle: number, waveformIndex: number, phaseOffset: number): void;
    next_value(blockSamples: number, bpm: number): number;
}

interface WasmLfoNodeConstructor {
    new(sampleRate: number): WasmLfoNode;
}

// ---------------------------------------------------------------------------
// SamplerNode
// ---------------------------------------------------------------------------
interface WasmSamplerNode extends WasmNoteInstrument {
    /** Drops every loaded zone and force-silences all voices. */
    clear_zones(): void;
    /**
     * Appends one zone. Call clear_zones() first when replacing the full set.
     * `startFrac`/`endFrac` (0..1) crop the playback region within `pcm`; `loopEnabled`
     * repeats that region for as long as the note is held instead of playing it once.
     */
    add_zone(
        pcm: Float32Array,
        sampleRate: number,
        rootMidi: number,
        lowMidi: number,
        highMidi: number,
        startFrac: number,
        endFrac: number,
        loopEnabled: boolean,
    ): void;
    set_adsr(attack: number, decay: number, sustain: number, release: number): void;
    set_gain(gain: number): void;
    set_max_voices(max: number): void;
    set_filter?(cutoffHz: number, resonance: number): void;
}

interface WasmSamplerNodeConstructor {
    new(sampleRate: number): WasmSamplerNode;
}

// ---------------------------------------------------------------------------
// GainNode
// ---------------------------------------------------------------------------
interface WasmGainNode extends WasmFreeable {
    gain: number;
    process(input: Float32Array, output: Float32Array): void;
}

interface WasmGainNodeConstructor {
    new(sampleRate: number): WasmGainNode;
}

// ---------------------------------------------------------------------------
// DistortionNode
// ---------------------------------------------------------------------------
interface WasmDistortionNode extends WasmFreeable {
    drive: number;
    output: number;
    process(input: Float32Array, output: Float32Array): void;
}

interface WasmDistortionNodeConstructor {
    new(sampleRate: number): WasmDistortionNode;
}

// ---------------------------------------------------------------------------
// MidiTransposeNode
// ---------------------------------------------------------------------------
interface WasmMidiTransposeNode extends WasmFreeable {
    set_params(semitones: number, clampLow: number, clampHigh: number, passOther: boolean): void;
    transform(status: number, data1: number, data2: number): Uint8Array | number[];
}

interface WasmMidiTransposeNodeConstructor {
    new(): WasmMidiTransposeNode;
}

// ---------------------------------------------------------------------------
// Aggregated WASM module namespace
// ---------------------------------------------------------------------------
interface WasmEngineModule {
    OscillatorNode: WasmOscillatorNodeConstructor;
    ReverbNode: WasmReverbNodeConstructor;
    SynthNode: WasmSynthNodeConstructor;
    MidiTransposeNode: WasmMidiTransposeNodeConstructor;
    LfoNode: WasmLfoNodeConstructor;
    GainNode: WasmGainNodeConstructor;
    DistortionNode: WasmDistortionNodeConstructor;
    SamplerNode: WasmSamplerNodeConstructor;
}
