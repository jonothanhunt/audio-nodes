"use client";
import React from 'react';
import { NodeShell } from "@/components/editor/NodeShell";
import { NodeSpec } from "@/components/editor/types";

interface SynthNodeData { preset?: string; waveform?: string; attack?: number; decay?: number; sustain?: number; release?: number; cutoff?: number; resonance?: number; glide?: number; gain?: number; maxVoices?: number; _connectedParams?: string[]; onParameterChange: (nodeId: string, key: string, value: unknown) => void;[k: string]: unknown; }
interface SynthNodeProps { id: string; selected?: boolean; data: SynthNodeData; }

export const spec: NodeSpec = {
    type: 'synth',
    // title omitted (registry provides)
    // accentColor & icon centralized in registry
    inputs: [{ id: 'midi', role: 'midi-in', label: 'MIDI In' }],
    outputs: [{ id: 'output', role: 'audio-out', label: 'Audio Out' }],
    params: [
        { key: 'preset', kind: 'select', default: 'Init', options: ['Init', 'Pluck', 'Pad', 'Bass'], label: 'Preset' },
        { key: 'waveform', kind: 'select', default: 'sawtooth', options: ['sine', 'sawtooth', 'square', 'triangle'], label: 'Waveform' },
        { key: 'attack', kind: 'number', default: 0.005, min: 0, step: 0.001, label: 'Attack' },
        { key: 'decay', kind: 'number', default: 0.12, min: 0, step: 0.001, label: 'Decay' },
        { key: 'sustain', kind: 'number', default: 0.7, min: 0, max: 1, step: 0.01, label: 'Sustain' },
        { key: 'release', kind: 'number', default: 0.12, min: 0, step: 0.001, label: 'Release' },
        { key: 'cutoff', kind: 'number', default: 10000, min: 20, max: 20000, step: 1, label: 'Cutoff', badge: 'Hz' },
        { key: 'resonance', kind: 'number', default: 0.2, min: 0, max: 1, step: 0.01, label: 'Resonance' },
        { key: 'glide', kind: 'number', default: 0, min: 0, step: 1, label: 'Glide' },
        { key: 'gain', kind: 'number', default: 0.5, min: 0, max: 1, step: 0.01, label: 'Gain' },
        { key: 'maxVoices', kind: 'number', default: 8, min: 1, max: 32, step: 1, label: 'Voices' }
    ],
    help: {
        description: 'Polyphonic subtractive synthesizer with ADSR envelope, filter and glide.',
        inputs: [
            { name: 'MIDI In', description: 'Incoming MIDI note events.' },
            { name: 'Preset', description: 'Preset patch selection.' },
            { name: 'Waveform', description: 'Primary oscillator waveform.' },
            { name: 'Attack/Decay/Sustain/Release', description: 'Amplitude envelope parameters.' },
            { name: 'Cutoff/Resonance', description: 'Filter frequency and resonance.' },
            { name: 'Glide', description: 'Portamento time between notes.' },
            { name: 'Gain', description: 'Output level.' },
            { name: 'Voices', description: 'Maximum simultaneous polyphony.' }
        ],
        outputs: [{ name: 'Audio Out', description: 'Synth audio output.' }]
    },
    // icon centralized in registry
};

/**
 * Preset param bundles. Selecting a preset writes these values once, the same way turning
 * a physical patch-select knob recalls a patch on a real synth — it is not a live-tracked
 * mode, so hand-tweaking a knob afterwards is not overwritten until you pick a preset again.
 * There's no filter envelope in this synth, so the character mostly comes from cutoff,
 * waveform and the amp envelope shape rather than a swept filter.
 */
const SYNTH_PRESETS: Record<string, Record<string, number | string>> = {
    Init: { waveform: 'sawtooth', attack: 0.005, decay: 0.12, sustain: 0.7, release: 0.12, cutoff: 10000, resonance: 0.2, glide: 0, gain: 0.5, maxVoices: 8 },
    Pluck: { waveform: 'sawtooth', attack: 0.001, decay: 0.08, sustain: 0.05, release: 0.15, cutoff: 3200, resonance: 0.3, glide: 0, gain: 0.5, maxVoices: 8 },
    Pad: { waveform: 'sawtooth', attack: 0.6, decay: 0.8, sustain: 0.85, release: 1.2, cutoff: 4000, resonance: 0.1, glide: 40, gain: 0.5, maxVoices: 8 },
    Bass: { waveform: 'square', attack: 0.002, decay: 0.1, sustain: 0.9, release: 0.08, cutoff: 900, resonance: 0.25, glide: 0, gain: 0.6, maxVoices: 4 },
};

export default function SynthesizerNode({ id, data, selected }: SynthNodeProps) {
    const { onParameterChange, preset } = data;

    // Skip the very first observation (mount/project-load): a saved project already has
    // correct param values alongside its saved preset name, and re-applying the bundle on
    // every load would stomp any hand-tweaked knobs saved with it.
    const prevPresetRef = React.useRef<string | undefined>(undefined);
    React.useEffect(() => {
        if (typeof preset !== 'string') return;
        const prev = prevPresetRef.current;
        prevPresetRef.current = preset;
        if (prev === undefined || prev === preset) return;
        const bundle = SYNTH_PRESETS[preset];
        if (!bundle) return;
        for (const [key, value] of Object.entries(bundle)) onParameterChange(id, key, value);
    }, [preset, id, onParameterChange]);

    return <NodeShell id={id} data={data} spec={spec} selected={selected} onParameterChange={onParameterChange} />;
}
