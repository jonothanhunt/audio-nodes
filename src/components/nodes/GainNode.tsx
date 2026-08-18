"use client";
import React from 'react';
import { NodeShell } from "@/components/editor/NodeShell";
import { NodeSpec } from "@/components/editor/types";

interface GainNodeData {
    gain?: number;
    _connectedParams?: string[];
    onParameterChange: (nodeId: string, key: string, value: unknown) => void;
    [k: string]: unknown;
}

interface GainNodeProps { id: string; selected?: boolean; data: GainNodeData; }

export const spec: NodeSpec = {
    type: 'gain',
    params: [
        { key: 'gain', kind: 'number', default: 1, min: 0, max: 2, step: 0.01, label: 'Gain' },
    ],
    inputs: [{ id: 'input', role: 'audio-in', label: 'Audio In' }],
    outputs: [{ id: 'output', role: 'audio-out', label: 'Audio Out' }],
    help: {
        description: 'A level trim: multiplies the audio signal by Gain. Use it to balance a mix or as a modulation-driven mult point.',
        inputs: [
            { name: 'Audio In', description: 'Audio signal input.' },
            { name: 'Gain', description: 'Level multiplier — 1 is unity, 0 is silence, up to 2 boosts by +6 dB.' },
        ],
        outputs: [
            { name: 'Audio Out', description: 'Scaled audio signal.' }
        ]
    },
};

export default function GainNode({ id, data, selected }: GainNodeProps) {
    const { onParameterChange } = data;
    return <NodeShell id={id} data={data} spec={spec} selected={selected} onParameterChange={onParameterChange} />;
}
