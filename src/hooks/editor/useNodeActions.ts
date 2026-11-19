"use client";
import { useCallback, useRef } from "react";
import { Node, Edge, ReactFlowInstance } from "@xyflow/react";
import { oppositeHandleRole, firstHandleForRole } from "@core-audio/client/specRegistry";
import type { HandleRole } from "@core-audio/client/handles";

type SendMidi = (
    sourceId: string,
    events: Array<{ data: [number, number, number]; atFrame?: number; atTimeMs?: number }>,
) => void;

type GenerateNodeId = () => string;
type SetNodes = React.Dispatch<React.SetStateAction<Node[]>>;
type SetEdges = React.Dispatch<React.SetStateAction<Edge[]>>;
type OnParameterChange = (nodeId: string, parameter: string, value: unknown) => void;
type OnEmitMidi = (sourceId: string, events: Array<{ data: [number, number, number]; atFrame?: number; atTimeMs?: number }>) => void;

interface UseNodeActionsOptions {
    sendMIDI: SendMidi;
    generateNodeId: GenerateNodeId;
    setNodes: SetNodes;
    setEdges: SetEdges;
    rfInstanceRef: React.RefObject<ReactFlowInstance | null>;
    handleParameterChange: OnParameterChange;
    handleEmitMidi: OnEmitMidi;
}

/** Node geometry helpers */
function getViewportCenter(rfInstanceRef: React.RefObject<ReactFlowInstance | null>) {
    const inst = rfInstanceRef.current;
    if (!inst) return { x: 0, y: 0 };

    // Attempt to find the wrapper element for better center calculation
    const container = (inst as { wrapper?: HTMLDivElement }).wrapper || (document.querySelector(".react-flow") as HTMLDivElement | null);
    const rect = container?.getBoundingClientRect();
    const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const cy = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;

    return inst.screenToFlowPosition({ x: cx, y: cy });
}

function getSelectionCentroid(nodesList: Node[]) {
    if (!nodesList.length) return { x: 0, y: 0 };
    const sx = nodesList.reduce((acc, n) => acc + (n.position?.x || 0), 0);
    const sy = nodesList.reduce((acc, n) => acc + (n.position?.y || 0), 0);
    return { x: sx / nodesList.length, y: sy / nodesList.length };
}

/**
 * Node actions: add-node, MIDI emit handler, copy/paste/duplicate.
 */
export function useNodeActions({
    sendMIDI,
    generateNodeId,
    setNodes,
    setEdges,
    rfInstanceRef,
    handleParameterChange,
    handleEmitMidi,
}: UseNodeActionsOptions) {
    const nodesRef = useRef<Node[]>([]);
    const edgesRef = useRef<Edge[]>([]);
    const clipboardRef = useRef<{ nodes: Node[]; edges: Edge[] } | null>(null);
    const pasteBumpRef = useRef<number>(0);

    // Expose stable refs for use in keyboard handler without stale closures
    const syncRefs = useCallback((nodes: Node[], edges: Edge[]) => {
        nodesRef.current = nodes;
        edgesRef.current = edges;
    }, []);

    const handleEmitMidiCb = useCallback(
        (sourceId: string, events: Array<{ data: [number, number, number]; atFrame?: number; atTimeMs?: number }>) => {
            sendMIDI(sourceId, events);
        },
        [sendMIDI],
    );

    const onAddNode = useCallback(
        (
            type: string,
            options?: {
                /** Defaults to the current viewport center — used to drop the node exactly
                 * where a dangling connection (or a canvas click) was released instead. */
                position?: { x: number; y: number };
                /** Auto-wires an edge to the new node — the dangling end of a connection the
                 * user dragged out and released on empty canvas. `role` is *that* end's role
                 * (e.g. "audio-out" if they dragged from an output); the new node's own
                 * matching handle (the opposite role) is resolved from its spec. */
                connect?: { nodeId: string; handleId: string | undefined; role: HandleRole };
            },
        ) => {
            if (type === "camera-hands" && nodesRef.current.some(n => n.type === "camera-hands")) {
                alert("Only one Camera Hands node can be added to the project to conserve resources.");
                return;
            }
            const pos = options?.position ?? getViewportCenter(rfInstanceRef);
            // A Group starts life much bigger than any other node's default footprint, and
            // (unlike every other node type) is meant to sit *behind* whatever's already on
            // the canvas rather than appear at the viewport's nominal top-left drop point.
            const isGroup = type === "group";
            const groupSize = { width: 360, height: 260 };
            const newNodeId = generateNodeId();
            const newNode: Node = {
                id: newNodeId,
                type,
                position: isGroup
                    ? { x: pos.x - groupSize.width / 2, y: pos.y - groupSize.height / 2 }
                    : pos,
                data: (() => {
                    const base: Record<string, unknown> = { onParameterChange: handleParameterChange };
                    if (["sequencer", "arpeggiator", "midi-input"].includes(type)) base.onEmitMidi = handleEmitMidi;
                    return base;
                })(),
                selected: true,
                ...(isGroup ? { ...groupSize, zIndex: -1 } : {}),
            };
            // zIndex alone isn't reliably enough to keep the Group painted behind everything
            // else — placing it first in the array (React Flow otherwise paints later array
            // entries on top) is what actually guarantees it. Every other node type keeps
            // appending to the end, same as before.
            setNodes(nds => {
                const deselected = nds.map(n => ({ ...n, selected: false }));
                return isGroup ? [newNode, ...deselected] : [...deselected, newNode];
            });

            if (options?.connect) {
                const { nodeId, handleId, role } = options.connect;
                const wantRole = oppositeHandleRole(role);
                const danglingIsSource = role.endsWith("-out");
                const match = wantRole ? firstHandleForRole(type, danglingIsSource ? "input" : "output", wantRole) : null;
                if (match) {
                    const newEdge: Edge = danglingIsSource
                        ? { id: `${nodeId}-${newNodeId}-${handleId ?? ""}-${match.handleId ?? ""}`, source: nodeId, sourceHandle: handleId, target: newNodeId, targetHandle: match.handleId }
                        : { id: `${newNodeId}-${nodeId}-${match.handleId ?? ""}-${handleId ?? ""}`, source: newNodeId, sourceHandle: match.handleId, target: nodeId, targetHandle: handleId };
                    setEdges(eds => [...eds, newEdge]);
                }
            }
        },
        [generateNodeId, setNodes, setEdges, handleParameterChange, handleEmitMidi, rfInstanceRef],
    );

    const getSelectedGraph = useCallback(() => {
        const selectedNodes = nodesRef.current.filter(n => n.selected);
        const selectedIds = new Set(selectedNodes.map(n => n.id));
        const selectedEdges = edgesRef.current.filter(e => selectedIds.has(e.source) && selectedIds.has(e.target));
        return { selectedNodes, selectedEdges };
    }, []);

    const duplicateGraph = useCallback(
        (nodesToCopy: Node[], edgesToCopy: Edge[], centerInViewport: boolean) => {
            let cameraCount = nodesRef.current.filter(n => n.type === "camera-hands").length;
            const validNodesToCopy = nodesToCopy.filter(n => {
                if (n.type === "camera-hands") {
                    if (cameraCount > 0) return false;
                    cameraCount++;
                }
                return true;
            });
            if (!validNodesToCopy.length) return;

            const idMap = new Map<string, string>();
            validNodesToCopy.forEach(n => idMap.set(n.id, generateNodeId()));
            const centerTarget = centerInViewport ? getViewportCenter(rfInstanceRef) : null;
            const centroid = getSelectionCentroid(validNodesToCopy);
            const bump = centerInViewport ? 0 : ((pasteBumpRef.current = (pasteBumpRef.current + 1) % 5), 24 + 6 * pasteBumpRef.current);
            const newNodes: Node[] = validNodesToCopy.map(n => {
                const delta = { x: (n.position?.x || 0) - centroid.x, y: (n.position?.y || 0) - centroid.y };
                const base = centerInViewport && centerTarget
                    ? { x: centerTarget.x + delta.x, y: centerTarget.y + delta.y }
                    : { x: (n.position?.x || 0) + bump, y: (n.position?.y || 0) + bump };
                return {
                    ...n,
                    id: idMap.get(n.id)!,
                    position: base,
                    selected: true,
                    data: { ...n.data }
                } as Node;
            });
            const newEdges: Edge[] = edgesToCopy
                .map(e => {
                    const s = idMap.get(e.source);
                    const t = idMap.get(e.target);
                    if (!s || !t) return null;
                    return { ...e, id: `${s}-${t}-${e.sourceHandle || ""}-${e.targetHandle || ""}-${Math.random().toString(36).slice(2, 8)}`, source: s, target: t } as Edge;
                })
                .filter(Boolean) as Edge[];
            setNodes(prev => [...prev.map(n => ({ ...(n as Node), selected: false } as Node)), ...newNodes]);
            setEdges(prev => [...prev, ...newEdges]);
        },
        [generateNodeId, setNodes, setEdges, rfInstanceRef],
    );

    const duplicateSelection = useCallback(
        (centerInViewport: boolean) => {
            const { selectedNodes, selectedEdges } = getSelectedGraph();
            duplicateGraph(selectedNodes, selectedEdges, centerInViewport);
        },
        [getSelectedGraph, duplicateGraph],
    );

    // Wraps a set of existing nodes in a new Group sized to their combined bounding box — the
    // "Group selection" quick action on the right-click context menu. No parentId/extent is
    // set on the member nodes (see the drag-follow comment in AudioNodesEditor.tsx); the new
    // Group just happens to be positioned so they already read as "inside" it.
    const groupSelection = useCallback(
        (selectedNodes: Node[]) => {
            if (selectedNodes.length === 0) return;
            const PADDING = 48; // also covers the label tab overlapping the top edge
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const n of selectedNodes) {
                const w = n.width ?? n.measured?.width ?? 200;
                const h = n.height ?? n.measured?.height ?? 100;
                minX = Math.min(minX, n.position.x);
                minY = Math.min(minY, n.position.y);
                maxX = Math.max(maxX, n.position.x + w);
                maxY = Math.max(maxY, n.position.y + h);
            }
            const newNode: Node = {
                id: generateNodeId(),
                type: "group",
                position: { x: minX - PADDING, y: minY - PADDING },
                width: maxX - minX + PADDING * 2,
                height: maxY - minY + PADDING * 2,
                data: { onParameterChange: handleParameterChange },
                selected: false,
                zIndex: -1,
            };
            // See onAddNode's comment — array order, not zIndex, is what actually keeps a
            // Group painted behind the nodes it's wrapping.
            setNodes(nds => [newNode, ...nds]);
        },
        [generateNodeId, setNodes, handleParameterChange],
    );

    return {
        handleEmitMidiCb,
        onAddNode,
        getSelectedGraph,
        duplicateGraph,
        duplicateSelection,
        groupSelection,
        clipboardRef,
        syncRefs,
        nodesRef,
        edgesRef,
    };
}
