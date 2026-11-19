/**
 * specRegistry — single source of truth for node specs.
 *
 * Imports every NodeSpec and provides `getHandleRoleFromSpec` so that
 * handles.ts can derive connection roles directly from the spec instead
 * of maintaining a parallel switch statement.
 */

import { NodeSpec } from "@/components/editor/types";
import { spec as oscillatorSpec } from "@/components/nodes/OscillatorNode";
import { spec as reverbSpec } from "@/components/nodes/ReverbNode";
import { spec as gainSpec } from "@/components/nodes/GainNode";
import { spec as distortionSpec } from "@/components/nodes/DistortionNode";
import { spec as samplerSpec } from "@/components/nodes/SamplerNode";
import { spec as speakerSpec } from "@/components/nodes/SpeakerNode";
import { spec as sequencerSpec } from "@/components/nodes/SequencerNode";
import { spec as arpeggiatorSpec } from "@/components/nodes/ArpeggiatorNode";
import { spec as synthSpec } from "@/components/nodes/SynthesizerNode";
import { spec as midiInputSpec } from "@/components/nodes/MidiInputNode";
import { spec as midiTransposeSpec } from "@/components/nodes/MidiTransposeNode";
import { spec as valueBoolSpec } from "@/components/nodes/ValueBoolNode";
import { spec as valueNumberSpec } from "@/components/nodes/ValueNumberNode";
import { spec as valueTextSpec } from "@/components/nodes/ValueTextNode";
import { spec as valueSelectSpec } from "@/components/nodes/ValueSelectNode";
import { spec as lfoSpec } from "@/components/nodes/LFONode";
import { spec as cameraHandsSpec } from "@/components/nodes/CameraHandsNode";
import { spec as logicCompareSpec } from "@/components/nodes/ValueCompareNode";
import { spec as logicGateSpec } from "@/components/nodes/ValueLogicNode";
import { spec as logicAddSpec } from "@/components/nodes/ValueAddNode";
import { spec as logicSubtractSpec } from "@/components/nodes/ValueSubtractNode";
import { spec as logicMultiplySpec } from "@/components/nodes/ValueMultiplyNode";
import { spec as logicDivideSpec } from "@/components/nodes/ValueDivideNode";
import { spec as logicConditionSpec } from "@/components/nodes/ValueConditionNode";
import { spec as logicToRangeSpec } from "@/components/nodes/ToRangeNode";
import { spec as logicFromRangeSpec } from "@/components/nodes/FromRangeNode";
import { HandleRole } from './handles';

type SpecLike = Pick<NodeSpec, "params" | "inputs" | "outputs">;

const SPEC_REGISTRY: Record<string, SpecLike> = {
    oscillator: oscillatorSpec,
    reverb: reverbSpec,
    gain: gainSpec,
    distortion: distortionSpec,
    sampler: samplerSpec,
    speaker: speakerSpec,
    sequencer: sequencerSpec as SpecLike,
    arpeggiator: arpeggiatorSpec,
    synth: synthSpec,
    "midi-input": midiInputSpec,
    "midi-transpose": midiTransposeSpec,
    "value-bool": valueBoolSpec,
    "value-number": valueNumberSpec,
    "value-text": valueTextSpec,
    "value-select": valueSelectSpec,
    lfo: lfoSpec,
    "camera-hands": cameraHandsSpec,
    "logic-compare": logicCompareSpec,
    "logic-gate": logicGateSpec,
    "logic-add": logicAddSpec,
    "logic-subtract": logicSubtractSpec,
    "logic-multiply": logicMultiplySpec,
    "logic-divide": logicDivideSpec,
    "logic-condition": logicConditionSpec,
    "logic-to-range": logicToRangeSpec,
    "logic-from-range": logicFromRangeSpec,
};

/**
 * Derive the connection role for a given (nodeType, handleId) pair by
 * looking up the node's NodeSpec. This replaces the switch in handles.ts.
 */
export function getHandleRoleFromSpec(
    nodeType: string | undefined,
    handleId: string | undefined,
): HandleRole {
    if (!nodeType) return "unknown";
    const spec = SPEC_REGISTRY[nodeType];
    if (!spec) return "unknown";

    // Check outputs
    for (const out of spec.outputs ?? []) {
        if (out.id === handleId || handleId == null) {
            return out.role as HandleRole;
        }
    }

    // Check explicit inputs (audio-in, midi-in, etc.)
    for (const inp of spec.inputs ?? []) {
        if (inp.id === handleId) {
            return inp.role as HandleRole;
        }
    }

    // Check params — each exposed param key becomes a param-in handle
    for (const p of spec.params ?? []) {
        if ((p as { handle?: boolean }).handle === false) continue; // explicitly hidden
        if (p.key === handleId) return "param-in";
    }

    return "unknown";
}

const OPPOSITE_ROLE: Partial<Record<HandleRole, HandleRole>> = {
    "audio-out": "audio-in",
    "audio-in": "audio-out",
    "midi-out": "midi-in",
    "midi-in": "midi-out",
    "param-out": "param-in",
    "param-in": "param-out",
};

/** The role that would connect validly to `role`, per the pairings `isValidConnection`
 * enforces (audio-out↔audio-in, midi-out↔midi-in, param-out↔param-in). */
export function oppositeHandleRole(role: HandleRole): HandleRole | undefined {
    return OPPOSITE_ROLE[role];
}

/** The first handle on `nodeType` matching `role` on the given side — `undefined` if none.
 * `handleId` may itself be `undefined` for a node whose single output/input has no explicit
 * id (still a valid target for `Connection.sourceHandle`/`targetHandle`, which accept null). */
export function firstHandleForRole(
    nodeType: string,
    side: "input" | "output",
    role: HandleRole,
): { handleId: string | undefined } | null {
    const spec = SPEC_REGISTRY[nodeType];
    if (!spec) return null;
    if (side === "output") {
        const out = (spec.outputs ?? []).find((o) => o.role === role);
        return out ? { handleId: out.id } : null;
    }
    const inp = (spec.inputs ?? []).find((i) => i.role === role);
    if (inp) return { handleId: inp.id };
    if (role === "param-in") {
        const p = (spec.params ?? []).find((p) => (p as { handle?: boolean }).handle !== false);
        return p ? { handleId: p.key } : null;
    }
    return null;
}

/** Every registered node type with at least one handle matching `role` on the given side —
 * the candidate list for "what could receive this dangling connection." */
export function nodeTypesWithRole(side: "input" | "output", role: HandleRole): string[] {
    return Object.keys(SPEC_REGISTRY).filter((type) => firstHandleForRole(type, side, role) !== null);
}
