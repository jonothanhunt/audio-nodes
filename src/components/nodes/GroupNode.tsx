"use client";
import React from "react";
import { NodeResizeControl } from "@xyflow/react";
import { ResizeCornerHandle } from "@/components/editor/ResizeCornerHandle";
import { NodeSpec } from "@/components/editor/types";

interface GroupNodeData {
    label?: string;
    onParameterChange: (nodeId: string, key: string, value: unknown) => void;
    [k: string]: unknown;
}
interface GroupNodeProps { id: string; selected?: boolean; data: GroupNodeData }

// No inputs/outputs/params — a Group is a purely visual container, not something audio or
// MIDI flows through. It doesn't use NodeShell (that renders a fixed audio-node card: title
// bar, handle layer, param rows) since a bare outline is the whole point.
export const spec: NodeSpec = {
    type: "group",
    params: [],
    inputs: [],
    outputs: [],
};

export default function GroupNode({ id, data, selected }: GroupNodeProps) {
    const { onParameterChange, label = "Group" } = data;

    return (
        <div className="h-full w-full min-w-[180px] min-h-[120px] relative">
            {selected && (
                <NodeResizeControl
                    position="bottom-right"
                    minWidth={180}
                    minHeight={120}
                    style={{
                        background: "transparent",
                        border: "none",
                        width: "32px",
                        height: "32px",
                        bottom: "0",
                        right: "0",
                    }}
                >
                    <ResizeCornerHandle color="#e2e8f0" />
                </NodeResizeControl>
            )}
            <div
                className="h-full w-full rounded-lg border-2 border-dashed transition-colors"
                style={{
                    borderColor: selected ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.45)",
                    background: "rgba(255, 255, 255, 0.035)",
                }}
            />
            {/* Label floats above the top-left corner, like a caption, rather than overlapping
                the outline itself — dragging the group by its border still works everywhere
                except this input. */}
            <input
                value={label}
                onChange={(e) => onParameterChange(id, "label", e.target.value)}
                onPointerDown={(e) => e.stopPropagation()}
                placeholder="Group"
                className="nodrag absolute -top-7 left-0 max-w-[80%] bg-transparent text-sm font-medium text-gray-200 placeholder-gray-500 focus:outline-none"
            />
        </div>
    );
}
