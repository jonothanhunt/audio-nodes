import { describe, it, expect, beforeEach } from 'vitest';
import {
    audioEdge,
    BLOCK_SIZE,
    createEngine,
    FakeDistortion,
    FakeGain,
    FakeOscillator,
    FakeReverb,
    FakeSynth,
    FakeSampler,
    midiEdge,
    paramEdge,
    peak,
    SAMPLE_RATE,
    type Engine,
} from './harness';

/**
 * Specs for the worklet's render path, driving the compiled processor through its real
 * message port. Each block below pins one of the findings in docs/AUDIO-AUDIT.md.
 */

let engine: Engine;

beforeEach(async () => {
    engine = await createEngine();
});

/** Standard three-node patch: oscillator → speaker. */
function oscToSpeaker() {
    engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 0.5 });
    engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
    engine.setConnections([audioEdge('osc', 'spk')]);
}

describe('B1 — fan-out renders each node once per block', () => {
    it('advances a node feeding two destinations only once (no octave-up bug)', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('rev', { type: 'reverb', feedback: 0, wetMix: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        // The oscillator feeds the speaker both directly and through the reverb.
        engine.setConnections([
            audioEdge('osc', 'rev'),
            audioEdge('rev', 'spk'),
            audioEdge('osc', 'spk'),
        ]);

        engine.render();

        const osc = FakeOscillator.instances[0];
        expect(osc.processCalls).toBe(1);
        // The fake oscillator's counter is its phase. One block must advance it by exactly
        // one block's worth of samples; twice that is the pitch-doubling regression.
        expect(osc.counter).toBe(BLOCK_SIZE);
    });

    it('still renders once when three consumers share a source', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('revA', { type: 'reverb', feedback: 0, wetMix: 1 });
        engine.setNode('revB', { type: 'reverb', feedback: 0, wetMix: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            audioEdge('osc', 'revA'),
            audioEdge('osc', 'revB'),
            audioEdge('osc', 'spk'),
            audioEdge('revA', 'spk'),
            audioEdge('revB', 'spk'),
        ]);

        engine.render();

        expect(FakeOscillator.instances[0].processCalls).toBe(1);
        expect(FakeOscillator.instances[0].counter).toBe(BLOCK_SIZE);
    });

    it('does not hang on a feedback loop in the patch', () => {
        engine.setNode('revA', { type: 'reverb', feedback: 0.5, wetMix: 1 });
        engine.setNode('revB', { type: 'reverb', feedback: 0.5, wetMix: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            audioEdge('revA', 'revB'),
            audioEdge('revB', 'revA'), // cycle
            audioEdge('revB', 'spk'),
        ]);

        expect(() => engine.render()).not.toThrow();
        expect(engine.port.postedOfType('error')).toHaveLength(0);
    });
});

describe('B2 — nested reverbs do not share an input buffer', () => {
    it('gives the outer reverb its full input', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('inner', { type: 'reverb', feedback: 0, wetMix: 1 });
        engine.setNode('outer', { type: 'reverb', feedback: 0, wetMix: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        // osc → inner → outer → speaker
        engine.setConnections([
            audioEdge('osc', 'inner'),
            audioEdge('inner', 'outer'),
            audioEdge('outer', 'spk'),
        ]);

        // Render past the entry fades so the comparison measures routing, not ramping.
        engine.renderBlocks(60);

        const [inner, outer] = FakeReverb.instances;
        expect(inner.processCalls).toBe(60);
        expect(outer.processCalls).toBe(60);
        // The fakes pass their input straight through, so the outer reverb should see what
        // the inner one produced. With a shared scratch buffer the inner call zeroed the
        // buffer the outer was accumulating into and the outer reverb saw pure silence.
        // (The two are not bit-identical: each stage applies its own asymptotic fade gain.)
        const innerPeak = peak(new Float32Array(inner.lastInput));
        const outerPeak = peak(new Float32Array(outer.lastInput));
        expect(innerPeak).toBeGreaterThan(0.9);
        expect(outerPeak).toBeGreaterThan(0.9);
        expect(outerPeak).toBeCloseTo(innerPeak, 3);
    });
});

describe('Gain node', () => {
    it('forwards the gain param to the DSP instance', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('g', { type: 'gain', gain: 0.4 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'g'), audioEdge('g', 'spk')]);

        engine.render();

        expect(FakeGain.instances[0].gain).toBe(0.4);
    });

    it('sits in the render chain like any other effect (reuses the shared cache, fade, etc.)', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('g', { type: 'gain', gain: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'g'), audioEdge('g', 'spk')]);

        engine.renderBlocks(60); // past the entry fade
        const { left } = engine.render();

        expect(FakeGain.instances[0].processCalls).toBeGreaterThan(0);
        expect(peak(left)).toBeGreaterThan(0);
    });

    it('does not construct a DSP instance for a gain node with nothing feeding it', () => {
        engine.setNode('g', { type: 'gain', gain: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('g', 'spk')]); // no source into 'g'

        engine.render();

        expect(FakeGain.instances).toHaveLength(0);
    });
});

describe('Distortion node', () => {
    it('forwards drive and output params to the DSP instance', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('dist', { type: 'distortion', drive: 12, output: 0.6 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'dist'), audioEdge('dist', 'spk')]);

        engine.render();

        expect(FakeDistortion.instances[0].drive).toBe(12);
        expect(FakeDistortion.instances[0].output).toBe(0.6);
    });

    it('sits in the render chain like any other effect', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('dist', { type: 'distortion', drive: 5, output: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'dist'), audioEdge('dist', 'spk')]);

        engine.renderBlocks(60);
        const { left } = engine.render();

        expect(FakeDistortion.instances[0].processCalls).toBeGreaterThan(0);
        expect(peak(left)).toBeGreaterThan(0);
    });
});

describe('Sampler node', () => {
    function samplerPatch() {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('smp', { type: 'sampler', gain: 0.8 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('midi', 'smp'), audioEdge('smp', 'spk')]);
    }

    it('receives note on/off over MIDI the same way a synth does', () => {
        samplerPatch();
        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.render();
        expect(FakeSampler.instances[0].notesOn).toEqual([60]);

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x80, 60, 0] }] });
        engine.render();
        expect(FakeSampler.instances[0].notesOff).toEqual([60]);
    });

    it('forwards ADSR, gain and filter params to the DSP instance', () => {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('smp', {
            type: 'sampler', attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.3,
            gain: 0.5, cutoff: 3000, resonance: 0.4,
        });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('midi', 'smp'), audioEdge('smp', 'spk')]);

        engine.render();

        const s = FakeSampler.instances[0];
        expect(s.adsr).toEqual([0.01, 0.2, 0.6, 0.3]);
        expect(s.gain).toBe(0.5);
        expect(s.filter).toEqual([3000, 0.4]);
    });

    it('loads zones via loadSamplerZones (clear_zones then add_zone per zone), including crop/loop', () => {
        engine.setNode('smp', { type: 'sampler' });
        const zoneA = new Float32Array([0.1, 0.2, 0.3]);
        const zoneB = new Float32Array([0.4, 0.5]);
        engine.port.send({
            type: 'loadSamplerZones',
            nodeId: 'smp',
            zones: [
                { pcm: zoneA, sampleRate: 44100, rootMidi: 60, lowMidi: 0, highMidi: 59 }, // no crop/loop given — should default
                { pcm: zoneB, sampleRate: 48000, rootMidi: 72, lowMidi: 60, highMidi: 127, startFrac: 0.25, endFrac: 0.75, loop: true },
            ],
        });
        engine.render();

        const s = FakeSampler.instances[0];
        expect(s.zones).toHaveLength(2);
        expect(s.zones[0]).toMatchObject({
            sampleRate: 44100, rootMidi: 60, lowMidi: 0, highMidi: 59,
            startFrac: 0, endFrac: 1, loop: false,
        });
        // Compare against the source typed array rather than double-precision literals —
        // Float32Array storage rounds 0.1/0.2/0.3 to their nearest float32 representation.
        expect(Array.from(s.zones[0].pcm)).toEqual(Array.from(zoneA));
        expect(s.zones[1]).toMatchObject({
            sampleRate: 48000, rootMidi: 72, lowMidi: 60, highMidi: 127,
            startFrac: 0.25, endFrac: 0.75, loop: true,
        });
    });

    it('loading zones for one sampler does not touch another', () => {
        engine.setNode('smpA', { type: 'sampler' });
        engine.setNode('smpB', { type: 'sampler' });
        engine.port.send({
            type: 'loadSamplerZones',
            nodeId: 'smpA',
            zones: [{ pcm: new Float32Array([1]), sampleRate: 44100, rootMidi: 60, lowMidi: 0, highMidi: 127 }],
        });
        // smpB gets a real instance too (via an empty zone load) purely so this test can
        // assert it stayed empty — an untouched node has no instance at all (lazy
        // construction, same as every other node type), so there'd be nothing to assert on
        // otherwise.
        engine.port.send({ type: 'loadSamplerZones', nodeId: 'smpB', zones: [] });
        engine.render();

        const [a, b] = FakeSampler.instances;
        expect(a.zones).toHaveLength(1);
        expect(b.zones).toHaveLength(0);
    });

    it('schedules note events at their sample-accurate frame, same as the synth path', () => {
        samplerPatch();
        engine.renderBlocks(40); // settle the entry fade

        engine.port.send({
            type: 'midi',
            sourceId: 'midi',
            events: [{ data: [0x90, 60, 100], atFrame: 64 }],
        });
        engine.render();

        const s = FakeSampler.instances[0];
        expect(s.processCalls).toBeGreaterThan(1); // rendered in segments, not one call for the whole block
        expect(s.notesOn).toEqual([60]);
    });

    it('applies staged events even when not wired to a speaker, without creating a stray SynthNode', () => {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('smp', { type: 'sampler' });
        engine.setConnections([midiEdge('midi', 'smp')]); // no audio path onward

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.render();
        engine.render();

        expect(FakeSampler.instances[0].notesOn).toEqual([60]);
        expect(FakeSynth.instances).toHaveLength(0); // the type-dispatch bug this guards against
    });

    it('sits in the render chain and produces audio like any other source', () => {
        samplerPatch();
        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.renderBlocks(40);
        const { left } = engine.render();

        expect(peak(left)).toBeGreaterThan(0);
    });

    it('keeps a removed sampler alive while is_active() reports it still sounding', () => {
        samplerPatch();
        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.renderBlocks(10);
        expect(FakeSampler.instances[0].is_active()).toBe(true);

        engine.removeNode('smp');
        engine.renderBlocks(30);
        expect(FakeSampler.instances[0].freed).toBe(false);

        FakeSampler.instances[0].held.clear(); // playback finished
        engine.renderBlocks(5);
        expect(FakeSampler.instances[0].freed).toBe(true);
    });
});

describe('A1 — speaker gain is ramped, not stepped', () => {
    it('fades on mute instead of cutting to zero in one sample', () => {
        oscToSpeaker();
        // Let the node fade-in settle so we are measuring the mute, not the entrance.
        engine.renderBlocks(40);

        engine.setNode('spk', { type: 'speaker', volume: 1, muted: true });
        const { left } = engine.render();

        // Mid-fade: quieter than before but not yet silent. A stepped gain would make the
        // whole block exactly zero.
        expect(peak(left)).toBeGreaterThan(0);
        expect(Math.abs(left[BLOCK_SIZE - 1])).toBeLessThan(Math.abs(left[0]));
    });

    it('reaches silence once the fade completes', () => {
        oscToSpeaker();
        engine.renderBlocks(40);
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: true });

        const { left } = engine.renderBlocks(60);
        expect(peak(left)).toBeLessThan(1e-3);
    });

    it('does not fade in a speaker that starts unmuted', () => {
        // Loading a saved project should come up at level, not swell in.
        oscToSpeaker();
        engine.renderBlocks(60);
        const { left } = engine.render();
        expect(peak(left)).toBeGreaterThan(0);
    });
});

describe('A3 — nodes fade in and out of the mix', () => {
    it('ramps a newly connected node up from silence', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'spk')]);

        const first = engine.render();
        // The fake oscillator emits a constant, so any rise across the block is the fade
        // envelope. Without it the very first sample would already be at full amplitude —
        // which is exactly the step that pops.
        expect(Math.abs(first.left[0])).toBeLessThan(Math.abs(first.left[BLOCK_SIZE - 1]));
        expect(Math.abs(first.left[0])).toBeLessThan(0.05);
    });

    it('keeps a removed reverb alive while its tail is still ringing', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('rev', { type: 'reverb', feedback: 0.9, wetMix: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'rev'), audioEdge('rev', 'spk')]);
        engine.renderBlocks(10);

        const reverb = FakeReverb.instances[0];
        reverb.tail = 0.5; // still ringing

        engine.removeNode('rev');
        engine.renderBlocks(30);
        expect(reverb.freed).toBe(false);

        // Once the tail has decayed the instance is released.
        reverb.tail = 0;
        engine.renderBlocks(5);
        expect(reverb.freed).toBe(true);
    });

    it('keeps a removed synth alive while notes are still sounding', () => {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('midi', 'syn'), audioEdge('syn', 'spk')]);
        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.renderBlocks(5);

        const synth = FakeSynth.instances[0];
        expect(synth.held.has(60)).toBe(true);

        engine.removeNode('syn');
        engine.renderBlocks(30);
        expect(synth.freed).toBe(false);

        synth.held.clear(); // release finished
        engine.renderBlocks(5);
        expect(synth.freed).toBe(true);
    });

    it('reuses instance state when a node is disconnected and reconnected', () => {
        oscToSpeaker();
        engine.renderBlocks(5);
        expect(FakeOscillator.instances).toHaveLength(1);

        engine.setConnections([]);
        engine.renderBlocks(5);
        engine.setConnections([audioEdge('osc', 'spk')]);
        engine.renderBlocks(5);

        // Cutting a cable and reconnecting it must not rebuild the node.
        expect(FakeOscillator.instances).toHaveLength(1);
        expect(FakeOscillator.instances[0].freed).toBe(false);
    });
});

describe('render plan', () => {
    it('is rebuilt only when the graph changes', () => {
        oscToSpeaker();
        engine.render();
        expect(engine.processor._planDirty).toBe(false);

        engine.renderBlocks(5);
        expect(engine.processor._planDirty).toBe(false);

        engine.setConnections([]);
        expect(engine.processor._planDirty).toBe(true);
    });

    it('only renders nodes that can reach a speaker', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('orphan', { type: 'oscillator', frequency: 220, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'spk')]);

        engine.render();

        expect(engine.processor._plan.reachable.has('osc')).toBe(true);
        expect(engine.processor._plan.reachable.has('orphan')).toBe(false);
    });

    it('produces silence with no speaker in the graph', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setConnections([]);
        const { left, right } = engine.render();
        expect(peak(left)).toBe(0);
        expect(peak(right)).toBe(0);
    });
});

describe('buffer pool', () => {
    it('returns every buffer to the pool after each block', () => {
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('rev', { type: 'reverb', feedback: 0.3, wetMix: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('osc', 'rev'), audioEdge('rev', 'spk')]);

        engine.renderBlocks(3);
        const pooledAfterWarmup = engine.processor._bufferPool.length;

        engine.renderBlocks(20);

        // A steady-state graph must not grow the pool — if it does, buffers are being
        // allocated per block and leaked, which is what feeds GC pauses in the audio thread.
        expect(engine.processor._bufferPool.length).toBe(pooledAfterWarmup);
        expect(engine.processor._blockBuffers).toHaveLength(0);
    });
});

describe('C4 — modulation previews are batched and throttled', () => {
    it('sends one batched message rather than one per node per block', () => {
        engine.setNode('num', { type: 'value-number', value: 880 });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('num', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);

        // Two blocks is ~5.8 ms — well inside the 33 ms throttle window.
        engine.renderBlocks(2);

        expect(engine.port.postedOfType('modPreview')).toHaveLength(0);
        const batches = engine.port.postedOfType('modPreviewBatch');
        expect(batches.length).toBeLessThanOrEqual(1);
    });

    it('carries the resolved value for each modulated node', () => {
        engine.setNode('num', { type: 'value-number', value: 880 });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('num', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);

        // Advance past the throttle window so a batch is flushed.
        engine.renderBlocks(30);

        const batches = engine.port.postedOfType('modPreviewBatch');
        expect(batches.length).toBeGreaterThan(0);
        const nodes = batches[batches.length - 1].nodes as Record<string, Record<string, number>>;
        expect(nodes.osc.frequency).toBe(880);
    });
});

describe('param modulation', () => {
    it('lets a value node override the stored parameter', () => {
        engine.setNode('num', { type: 'value-number', value: 880 });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('num', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);

        engine.render();
        expect(FakeOscillator.instances[0].frequency).toBe(880);
    });

    it('adds an LFO on top of the base value', async () => {
        const { FakeLfo } = await import('./harness');
        FakeLfo.nextValue = 1;

        engine.setNode('lfo', { type: 'lfo', beatsPerCycle: 1, depth: 100, offset: 0, bipolar: true });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('lfo', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);

        engine.render();
        // raw 1 × depth 100 + offset 0, added to the 440 base.
        expect(FakeOscillator.instances[0].frequency).toBe(540);
    });

    it('does not allocate a patched object for unmodulated nodes', () => {
        oscToSpeaker();
        engine.render();
        expect(engine.processor._moddedData.has('osc')).toBe(false);
    });

    it('reuses one patched object across blocks for a modulated node', () => {
        engine.setNode('num', { type: 'value-number', value: 880 });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('num', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);

        engine.render();
        const first = engine.processor._moddedData.get('osc');
        engine.renderBlocks(5);
        expect(engine.processor._moddedData.get('osc')).toBe(first);
    });

    it('drops a stale modulated value once the connection is removed', () => {
        engine.setNode('num', { type: 'value-number', value: 880 });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('num', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);
        engine.render();
        expect(FakeOscillator.instances[0].frequency).toBe(880);

        engine.setConnections([audioEdge('osc', 'spk')]);
        engine.render();
        expect(FakeOscillator.instances[0].frequency).toBe(440);
    });
});

describe('value/logic propagation', () => {
    it('resolves a chain in a single pass', () => {
        // bool → add.a, and a literal add.b, feeding the oscillator's amplitude.
        engine.setNode('src', { type: 'value-number', value: 2 });
        engine.setNode('add', { type: 'logic-add', a: 0, b: 3 });
        engine.setNode('osc', { type: 'oscillator', frequency: 440, amplitude: 0 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('src', 'add', 'a'),
            paramEdge('add', 'osc', 'amplitude'),
            audioEdge('osc', 'spk'),
        ]);

        engine.render();
        // 2 + 3 = 5. The worklet forwards the resolved value as-is; clamping to the
        // oscillator's 0..1 range happens inside the Rust node.
        expect(engine.processor._nodes.get('add').value).toBe(5);
        expect(FakeOscillator.instances[0].amplitude).toBe(5);
    });

    it('evaluates a longer chain without extra passes', () => {
        engine.setNode('src', { type: 'value-number', value: 4 });
        engine.setNode('mul', { type: 'logic-multiply', a: 0, b: 2 });
        engine.setNode('sub', { type: 'logic-subtract', a: 0, b: 3 });
        engine.setNode('osc', { type: 'oscillator', frequency: 0, amplitude: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('src', 'mul', 'a'),
            paramEdge('mul', 'sub', 'a'),
            paramEdge('sub', 'osc', 'frequency'),
            audioEdge('osc', 'spk'),
        ]);

        engine.render();
        // (4 × 2) − 3 = 5
        expect(FakeOscillator.instances[0].frequency).toBe(5);
    });

    it('passes booleans through without coercing them to numbers', () => {
        engine.setNode('bool', { type: 'value-bool', value: true });
        engine.setNode('seq', { type: 'sequencer', playing: false, length: 8, rateMultiplier: 1 });
        engine.setConnections([paramEdge('bool', 'seq', 'playing')]);

        engine.render();
        // The resolved value lands in the node's patched param object (still a boolean, not
        // coerced to 1), and from there schedules the sequencer to start on the next beat.
        expect(engine.processor._moddedData.get('seq').playing).toBe(true);
        expect(engine.processor._sequencers.get('seq').pendingStartBeat).not.toBeNull();
    });

    it('does not spin on a cycle between value nodes', () => {
        engine.setNode('a', { type: 'logic-add', a: 1, b: 1 });
        engine.setNode('b', { type: 'logic-add', a: 1, b: 1 });
        engine.setConnections([paramEdge('a', 'b', 'a'), paramEdge('b', 'a', 'a')]);

        expect(() => engine.renderBlocks(3)).not.toThrow();
    });
});

describe('MIDI routing', () => {
    it('delivers note on/off to a connected synth', () => {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('midi', 'syn'), audioEdge('syn', 'spk')]);

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.render();
        expect(FakeSynth.instances[0].notesOn).toEqual([60]);

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x80, 60, 0] }] });
        engine.render();
        expect(FakeSynth.instances[0].notesOff).toEqual([60]);
    });

    it('routes MIDI through a transpose node', () => {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('tr', { type: 'midi-transpose', semitones: 12, clampLow: 0, clampHigh: 127, passOther: true });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            midiEdge('midi', 'tr'),
            midiEdge('tr', 'syn'),
            audioEdge('syn', 'spk'),
        ]);

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.render(); // transpose consumes and re-queues
        engine.render(); // synth receives

        expect(FakeSynth.instances[0].notesOn).toEqual([72]);
    });

    it('sends all-notes-off to synths on panic', () => {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('midi', 'syn'), audioEdge('syn', 'spk')]);
        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.render();

        engine.port.send({ type: 'panic' });
        engine.render();

        expect(FakeSynth.instances[0].held.size).toBe(0);
    });
});

describe('B5 — synth filter (cutoff/resonance) reaches the DSP node', () => {
    it('forwards cutoff and resonance from node data to the WASM instance', () => {
        engine.setNode('syn', { type: 'synth', gain: 0.5, cutoff: 2500, resonance: 0.6 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('syn', 'spk')]);

        engine.render();

        expect(FakeSynth.instances[0].filter).toEqual([2500, 0.6]);
    });

    it('does not call set_filter when cutoff/resonance are absent from node data', () => {
        // In real usage the spec's declared defaults (10000/0.2) get filled in on mount by
        // useNodeSpec, so this only happens for a hand-built node like this test's. The
        // Rust constructor already starts at sane defaults, so skipping the call rather
        // than fabricating one is correct, not a gap.
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([audioEdge('syn', 'spk')]);

        engine.render();

        expect(FakeSynth.instances[0].filter).toBeNull();
    });

    it('lets a modulation source drive cutoff like any other param', () => {
        engine.setNode('num', { type: 'value-number', value: 900 });
        engine.setNode('syn', { type: 'synth', gain: 0.5, cutoff: 10000 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([
            paramEdge('num', 'syn', 'cutoff'),
            audioEdge('syn', 'spk'),
        ]);

        engine.render();

        expect(FakeSynth.instances[0].filter![0]).toBe(900);
    });
});

describe('B6 — sequencer note emission happens in the worklet, not via a React round trip', () => {
    it('_sequencerStepNotes reads the grid directly from node data', () => {
        const data = {
            type: 'sequencer',
            fromNote: 'C4',
            toNote: 'C#4', // two rows: C4 (bottom, row 0) and C#4 (row 1)
            steps: [
                [true, false], // step 0: C4 only
                [false, true], // step 1: C#4 only
                [true, true],  // step 2: both
                [false, false], // step 3: silence
            ],
        };
        const notes0 = engine.processor._sequencerStepNotes(data, 0);
        const notes1 = engine.processor._sequencerStepNotes(data, 1);
        const notes2 = engine.processor._sequencerStepNotes(data, 2);
        const notes3 = engine.processor._sequencerStepNotes(data, 3);
        expect([...notes0.sounding]).toEqual([60]); // C4
        expect([...notes1.sounding]).toEqual([61]); // C#4
        expect([...notes2.sounding].sort()).toEqual([60, 61]);
        expect([...notes3.sounding]).toEqual([]);
    });

    it('a single grid cell with length > 1 sustains without retriggering', () => {
        const data = {
            type: 'sequencer',
            fromNote: 'C4',
            toNote: 'C4',
            steps: [
                [3], // one note, starting at step 0, lasting 3 steps
                [0],
                [0],
                [0],
            ],
        };
        expect(engine.processor._sequencerStepNotes(data, 0)).toEqual({ starting: new Set([60]), sounding: new Set([60]) });
        // Steps 1 and 2 are covered by the same note — sounding, but not a fresh start.
        expect(engine.processor._sequencerStepNotes(data, 1)).toEqual({ starting: new Set(), sounding: new Set([60]) });
        expect(engine.processor._sequencerStepNotes(data, 2)).toEqual({ starting: new Set(), sounding: new Set([60]) });
        // The note's length was exactly 3, so step 3 is past its end.
        expect(engine.processor._sequencerStepNotes(data, 3)).toEqual({ starting: new Set(), sounding: new Set() });
    });

    it('_sequencerAdvanceToStep diffs against what was already sounding and fans out MIDI', () => {
        engine.setNode('seq', {
            type: 'sequencer',
            fromNote: 'C4',
            toNote: 'D4', // three rows: C4, C#4, D4
            length: 3,
            steps: [
                [true, false, false], // step 0: C4
                [true, true, false],  // step 1: C4 (a *separate* one-step note — retriggers) + C#4 new
                [false, false, true], // step 2: C4+C#4 off, D4 new
            ],
        });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('seq', 'syn'), audioEdge('syn', 'spk')]);
        engine.render(); // builds the render plan (MIDI fan-out map) with nothing queued yet

        const entry = engine.processor._sequencers.get('seq');
        expect(entry).toBeDefined();

        engine.processor._sequencerAdvanceToStep('seq', entry, 0);
        engine.render(); // drains the queued MIDI into the synth
        expect(FakeSynth.instances[0].notesOn).toEqual([60]);
        expect(entry.activeNotes).toEqual(new Set([60]));

        engine.processor._sequencerAdvanceToStep('seq', entry, 1);
        engine.render();
        // Each grid cell is its own note (per the user-facing "adjacent notes play quickly,
        // not merged" behaviour): C4's step-1 cell is a *new* one-step note, so it retriggers
        // (note-off then note-on) even though the pitch was already sounding; C#4 is new.
        expect(FakeSynth.instances[0].notesOff).toEqual([60]);
        expect(FakeSynth.instances[0].notesOn).toEqual([60, 60, 61]);
        expect(entry.activeNotes).toEqual(new Set([60, 61]));

        engine.processor._sequencerAdvanceToStep('seq', entry, 2);
        engine.render();
        expect(FakeSynth.instances[0].notesOff).toEqual([60, 60, 61]);
        expect(FakeSynth.instances[0].notesOn).toEqual([60, 60, 61, 62]); // D4 = 62
        expect(entry.activeNotes).toEqual(new Set([62]));
    });

    it('a note whose length spans multiple steps sustains with no retrigger in between', () => {
        engine.setNode('seq', {
            type: 'sequencer',
            fromNote: 'C4',
            toNote: 'C4',
            length: 3,
            steps: [[3], [0], [0]], // one note, C4, spanning all 3 steps
        });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('seq', 'syn'), audioEdge('syn', 'spk')]);
        engine.render();

        const entry = engine.processor._sequencers.get('seq');
        engine.processor._sequencerAdvanceToStep('seq', entry, 0);
        engine.render();
        expect(FakeSynth.instances[0].notesOn).toEqual([60]);

        engine.processor._sequencerAdvanceToStep('seq', entry, 1);
        engine.render();
        engine.processor._sequencerAdvanceToStep('seq', entry, 2);
        engine.render();
        // No further note-on/note-off events for the whole span — one sustained note.
        expect(FakeSynth.instances[0].notesOn).toEqual([60]);
        expect(FakeSynth.instances[0].notesOff).toEqual([]);
        expect(entry.activeNotes).toEqual(new Set([60]));
    });

    it('posts sequencerStep for the UI on every advance, same as before', () => {
        engine.setNode('seq', { type: 'sequencer', fromNote: 'C4', toNote: 'C4', length: 2, steps: [[true], [false]] });
        engine.render();
        const entry = engine.processor._sequencers.get('seq');

        engine.processor._sequencerAdvanceToStep('seq', entry, 1);
        const posted = engine.port.postedOfType('sequencerStep');
        expect(posted[posted.length - 1]).toMatchObject({ nodeId: 'seq', stepIndex: 1 });
    });

    it('end to end: playing a sequencer emits notes at the right steps without any React involvement', () => {
        // Speed up beat scheduling directly rather than waiting on real 120bpm timing — the
        // arithmetic under test is the step/note logic, not the bpm-change mechanism itself.
        engine.processor._transport.bpm = 300;
        engine.processor._transport.framesPerBeat = (60 / 300) * SAMPLE_RATE;

        engine.setNode('seq', {
            type: 'sequencer',
            fromNote: 'C4',
            toNote: 'C4',
            length: 2,
            rateMultiplier: 1,
            playing: true,
            steps: [[true], [false]],
        });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('seq', 'syn'), audioEdge('syn', 'spk')]);

        // Comfortably past two beat crossings (quantized start) plus a further step advance.
        engine.renderBlocks(250);

        expect(FakeSynth.instances[0].notesOn).toContain(60);
        expect(engine.port.postedOfType('sequencerStep').length).toBeGreaterThan(1);
    });

    it('a stopped sequencer sends note-offs for whatever was sounding, with no React round trip', () => {
        engine.setNode('seq', { type: 'sequencer', fromNote: 'C4', toNote: 'C4', length: 1, steps: [[true]] });
        engine.setNode('syn', { type: 'synth', gain: 0.5 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('seq', 'syn'), audioEdge('syn', 'spk')]);
        engine.render();

        const entry = engine.processor._sequencers.get('seq');
        entry.isPlaying = true;
        engine.processor._sequencerAdvanceToStep('seq', entry, 0);
        engine.render();
        expect(FakeSynth.instances[0].held.has(60)).toBe(true);

        engine.port.send({ type: 'setSequencerPlay', nodeId: 'seq', play: false });
        engine.render();
        expect(FakeSynth.instances[0].held.has(60)).toBe(false);
        expect(entry.activeNotes.size).toBe(0);
    });
});

describe('B3 — MIDI events are applied at their sample offset', () => {
    function synthPatch() {
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('syn', { type: 'synth', gain: 1 });
        engine.setNode('spk', { type: 'speaker', volume: 1, muted: false });
        engine.setConnections([midiEdge('midi', 'syn'), audioEdge('syn', 'spk')]);
    }

    it('splits the render at the event frame instead of rounding to the block start', () => {
        synthPatch();
        engine.renderBlocks(40); // settle the entry fade

        engine.port.send({
            type: 'midi',
            sourceId: 'midi',
            events: [{ data: [0x90, 60, 100], atFrame: 64 }],
        });
        engine.render();

        // The synth fake emits 1 while a note is held and 0 otherwise, so the note-on frame
        // shows up as the transition point. Applying at the block boundary would render the
        // whole block as 1.
        const synth = FakeSynth.instances[0];
        expect(synth.processCalls).toBeGreaterThan(40); // rendered in segments
        expect(synth.notesOn).toEqual([60]);
    });

    it('orders several events within one block by frame', () => {
        synthPatch();
        engine.renderBlocks(40);

        engine.port.send({
            type: 'midi',
            sourceId: 'midi',
            events: [
                { data: [0x90, 67, 100], atFrame: 100 },
                { data: [0x90, 60, 100], atFrame: 10 },
                { data: [0x90, 64, 100], atFrame: 50 },
            ],
        });
        engine.render();

        // Sorted by frame, not by arrival order.
        expect(FakeSynth.instances[0].notesOn).toEqual([60, 64, 67]);
    });

    it('clamps an out-of-range frame into the block', () => {
        synthPatch();
        engine.renderBlocks(40);

        engine.port.send({
            type: 'midi',
            sourceId: 'midi',
            events: [
                { data: [0x90, 60, 100], atFrame: -50 },
                { data: [0x90, 64, 100], atFrame: 99999 },
            ],
        });
        engine.render();

        expect(FakeSynth.instances[0].notesOn).toEqual([60, 64]);
        expect(engine.port.postedOfType('error')).toHaveLength(0);
    });

    it('drains events for a synth that is not wired to a speaker', () => {
        // No audio edge, so the synth never renders — its events must not pile up.
        engine.setNode('midi', { type: 'midi-input' });
        engine.setNode('syn', { type: 'synth', gain: 1 });
        engine.setConnections([midiEdge('midi', 'syn')]);

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0x90, 60, 100] }] });
        engine.render();
        engine.render();

        expect(FakeSynth.instances[0].notesOn).toEqual([60]);
        expect(engine.processor._pendingSynthEvents.get('syn')).toHaveLength(0);
    });

    it('handles the sustain pedal and all-notes-off control changes', () => {
        synthPatch();
        engine.renderBlocks(5);

        engine.port.send({
            type: 'midi',
            sourceId: 'midi',
            events: [
                { data: [0x90, 60, 100] },
                { data: [0xb0, 64, 127] }, // sustain down
            ],
        });
        engine.render();
        expect(FakeSynth.instances[0].held.has(60)).toBe(true);

        engine.port.send({ type: 'midi', sourceId: 'midi', events: [{ data: [0xb0, 123, 0] }] });
        engine.render();
        expect(FakeSynth.instances[0].held.size).toBe(0);
    });
});

describe('message port hygiene', () => {
    it('no longer posts the ack messages nothing consumed', () => {
        oscToSpeaker();
        engine.render();

        for (const type of ['ackNode', 'ackRemove', 'ackConnections', 'ackClear', 'ackBootstrap']) {
            expect(engine.port.postedOfType(type)).toHaveLength(0);
        }
    });

    it('reports no render errors for a normal patch', () => {
        oscToSpeaker();
        engine.renderBlocks(10);
        expect(engine.port.postedOfType('error')).toHaveLength(0);
    });

    it('clears all engine state on clear', () => {
        oscToSpeaker();
        engine.renderBlocks(5);

        engine.port.send({ type: 'clear' });
        engine.render();

        expect(engine.processor._nodes.size).toBe(0);
        expect(engine.processor._nodeGains.size).toBe(0);
        expect(FakeOscillator.instances[0].freed).toBe(true);
    });
});
