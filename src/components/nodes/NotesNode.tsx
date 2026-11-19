import { NodeResizeControl, useReactFlow } from '@xyflow/react';
import { NodeShell } from "@/components/editor/NodeShell";
import { ResizeCornerHandle } from "@/components/editor/ResizeCornerHandle";
import { NodeSpec } from "@/components/editor/types";
import { getNodeMeta } from "@core-audio/client/nodeRegistry";


interface NotesNodeData {
    text?: string;
    width?: number;
    height?: number;
    onParameterChange: (nodeId: string, key: string, value: unknown) => void;
    [k: string]: unknown;
}

interface NotesNodeProps {
    id: string;
    selected?: boolean;
    data: NotesNodeData;
}

export const spec: NodeSpec = {
    type: 'notes',
    params: [],
    inputs: [],
    outputs: [],
};

export default function NotesNode({ id, data, selected }: NotesNodeProps) {
    const { onParameterChange, text = "" } = data;
    const { accentColor } = getNodeMeta('notes');

    const { setNodes } = useReactFlow();

    const handleFocus = () => {
        setNodes((nds) =>
            nds.map((node) => {
                if (node.id === id) {
                    return { ...node, selected: true };
                }
                return { ...node, selected: false };
            })
        );
    };

    return (
        <div className="h-full w-full min-w-[200px] min-h-[150px] flex flex-col justify-start">
            {selected && (
                <NodeResizeControl
                    position="bottom-right"
                    minWidth={200}
                    minHeight={150}
                    style={{
                        background: 'transparent',
                        border: 'none',
                        width: '32px',
                        height: '32px',
                        bottom: '0',
                        right: '0',
                    }}
                >
                    <ResizeCornerHandle color={accentColor} />
                </NodeResizeControl>
            )}
            <NodeShell
                id={id}
                data={data}
                spec={spec}
                selected={selected}
                onParameterChange={onParameterChange}
                bodyClassName="bg-yellow-200"
            >
                <div className="flex-1 flex flex-col min-h-0 h-full justify-start items-stretch">
                    <textarea
                        value={text}
                        onChange={(e) => onParameterChange(id, 'text', e.target.value)}
                        onFocus={handleFocus}
                        placeholder="Write your note here..."
                        className="nodrag nowheel w-full h-full min-h-[100px] bg-transparent text-yellow-950 placeholder-yellow-800/50 resize-none focus:outline-none text-2xl font-normal leading-relaxed p-0 border-none scrollbar-thin scrollbar-thumb-yellow-700/40 tracking-wide flex-1"
                        style={{
                            fontFamily: 'inherit',
                            background: 'transparent',
                            textAlign: 'left',
                            verticalAlign: 'top'
                        }}
                    />
                </div>
            </NodeShell>
        </div>
    );
}
