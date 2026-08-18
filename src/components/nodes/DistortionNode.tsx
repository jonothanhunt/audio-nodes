"use client";
import React from 'react';
import { NodeShell } from "@/components/editor/NodeShell";
import { NodeSpec } from "@/components/editor/types";

interface DistortionNodeData {
    drive?: number;
    output?: number;
    _connectedParams?: string[];
    onParameterChange: (nodeId: string, key: string, value: unknown) => void;
    [k: string]: unknown;
}

interface DistortionNodeProps { id: string; selected?: boolean; data: DistortionNodeData; }

export const spec: NodeSpec = {
    type: 'distortion',
    params: [
        { key: 'drive', kind: 'number', default: 1, min: 1, max: 30, step: 0.1, label: 'Drive' },
        { key: 'output', kind: 'number', default: 1, min: 0, max: 1, step: 0.01, label: 'Output' },
    ],
    inputs: [{ id: 'input', role: 'audio-in', label: 'Audio In' }],
    outputs: [{ id: 'output', role: 'audio-out', label: 'Audio Out' }],
    help: {
        description: 'Soft-clip saturation/overdrive. Drive pushes the signal into saturation; Output trims the level back down afterwards.',
        inputs: [
            { name: 'Audio In', description: 'Audio signal input.' },
            { name: 'Drive', description: 'How hard the signal is pushed into saturation — 1 is clean, higher is more crunch/fuzz.' },
            { name: 'Output', description: 'Level trim applied after saturation.' },
        ],
        outputs: [
            { name: 'Audio Out', description: 'Saturated audio signal.' }
        ]
    },
};

export default function DistortionNode({ id, data, selected }: DistortionNodeProps) {
    const { onParameterChange } = data;
    return <NodeShell id={id} data={data} spec={spec} selected={selected} onParameterChange={onParameterChange} />;
}
