"use client";
/**
 * Main node-based audio editor entry point.
 * Orchestrates React Flow, the AudioEngine, MIDI integration, and project persistence.
 */

import React, { useCallback } from "react";
import {
    ReactFlow,
    MiniMap,
    Background,
    BackgroundVariant,
    ReactFlowInstance,
    useNodesInitialized,
    useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ChevronLeft, ChevronRight } from "lucide-react";

import NodeLibrary from "@/components/editor/NodeLibrary";
import OscillatorNode from "@/components/nodes/OscillatorNode";
import ReverbNode from "@/components/nodes/ReverbNode";
import GainNode from "@/components/nodes/GainNode";
import DistortionNode from "@/components/nodes/DistortionNode";
import SamplerNode from "@/components/nodes/SamplerNode";
import SpeakerNode from "@/components/nodes/SpeakerNode";
import SequencerNode from "@/components/nodes/SequencerNode";
import ArpeggiatorNode from "@/components/nodes/ArpeggiatorNode";
import SynthesizerNode from "@/components/nodes/SynthesizerNode";
import MidiInputNode from "@/components/nodes/MidiInputNode";
import SaveLoadPanel from "@/components/editor/SaveLoadPanel";
import SidebarHeaderInfo from "@/components/editor/SidebarHeaderInfo";
import { useProjectPersistence } from "@/hooks/state/useProjectPersistence";
import { useMidiAccess } from "@/hooks/hardware/useMidiAccess";
import { useEditorKeyboard } from "@/hooks/editor/useEditorKeyboard";
import MidiTransposeNode from "@/components/nodes/MidiTransposeNode";
import GradientEdge from "@/components/editor/GradientEdge";
import { getNodeMeta } from "@core-audio/client/nodeRegistry";
import { getHandleRole } from "@core-audio/client/handles";
import { nodeTypesWithRole, oppositeHandleRole } from "@core-audio/client/specRegistry";
import type { HandleRole } from "@core-audio/client/handles";
import type { OnConnectStartParams, Node, Edge, OnNodesChange, OnEdgesChange, OnConnect, Connection, OnConnectEnd } from "@xyflow/react";
import AddNodeMenu from "@/components/editor/AddNodeMenu";
import ValueBoolNode from "@/components/nodes/ValueBoolNode";
import CameraHandsNode from "@/components/nodes/CameraHandsNode";
import ValueNumberNode from "@/components/nodes/ValueNumberNode";
import ValueTextNode from "@/components/nodes/ValueTextNode";
import ValueSelectNode from "@/components/nodes/ValueSelectNode";
import TransportPill from "@/components/shared/TransportPill";
import LFONode from "@/components/nodes/LFONode";
import ValueCompareNode from "@/components/nodes/ValueCompareNode";
import ValueLogicNode from "@/components/nodes/ValueLogicNode";
import ValueAddNode from "@/components/nodes/ValueAddNode";
import ValueSubtractNode from "@/components/nodes/ValueSubtractNode";
import ValueMultiplyNode from "@/components/nodes/ValueMultiplyNode";
import ValueDivideNode from "@/components/nodes/ValueDivideNode";
import ValueConditionNode from "@/components/nodes/ValueConditionNode";
import ToRangeNode from "@/components/nodes/ToRangeNode";
import FromRangeNode from "@/components/nodes/FromRangeNode";
import NotesNode from "@/components/nodes/NotesNode";
import GroupNode from "@/components/nodes/GroupNode";
import { ConnectedParamsProvider } from "@/components/editor/ConnectedParamsContext";
import { AudioManagerProvider } from "@core-audio/client/AudioManagerContext";
import { AudioManager } from "@core-audio/client/audioManager";

const nodeTypes = {
    oscillator: OscillatorNode,
    reverb: ReverbNode,
    gain: GainNode,
    distortion: DistortionNode,
    sampler: SamplerNode,
    speaker: SpeakerNode,
    sequencer: SequencerNode,
    arpeggiator: ArpeggiatorNode,
    synth: SynthesizerNode,
    "midi-input": MidiInputNode,
    "midi-transpose": MidiTransposeNode,
    "value-bool": ValueBoolNode,
    "value-number": ValueNumberNode,
    "value-text": ValueTextNode,
    "value-select": ValueSelectNode,
    lfo: LFONode,
    "camera-hands": CameraHandsNode,
    "logic-compare": ValueCompareNode,
    "logic-gate": ValueLogicNode,
    "logic-add": ValueAddNode,
    "logic-subtract": ValueSubtractNode,
    "logic-multiply": ValueMultiplyNode,
    "logic-divide": ValueDivideNode,
    "logic-condition": ValueConditionNode,
    "logic-to-range": ToRangeNode,
    "logic-from-range": FromRangeNode,
    notes: NotesNode,
    group: GroupNode,
};

const edgeTypes = { gradient: GradientEdge };

interface AudioNodesEditorProps {
    nodes: Node[];
    edges: Edge[];
    audioInitialized: boolean;
    audioManager: AudioManager;
    setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
    onNodesChange: OnNodesChange;
    onEdgesChange: OnEdgesChange;
    onConnect: OnConnect;
    isValidConnection: (connection: Connection | Edge) => boolean;
    onAddNode: (
        type: string,
        options?: {
            position?: { x: number; y: number };
            connect?: { nodeId: string; handleId: string | undefined; role: HandleRole };
        },
    ) => void;
    initializeAudio: () => Promise<boolean>;
    persistence: ReturnType<typeof useProjectPersistence>;
    rfInstanceRef: React.MutableRefObject<ReactFlowInstance | null>;
    nodeActions: {
        getSelectedGraph: () => { selectedNodes: Node[]; selectedEdges: Edge[] };
        duplicateGraph: (nodes: Node[], edges: Edge[], center: boolean) => void;
        duplicateSelection: (center: boolean) => void;
        groupSelection: (nodes: Node[]) => void;
        clipboardRef: React.MutableRefObject<{ nodes: Node[]; edges: Edge[] } | null>;
        nodesRef: React.MutableRefObject<Node[]>;
    };
}

export default function AudioNodesEditor({
    nodes,
    edges,
    audioInitialized,
    audioManager,
    setNodes,
    onNodesChange,
    onEdgesChange,
    onConnect,
    isValidConnection,
    onAddNode,
    initializeAudio,
    persistence,
    rfInstanceRef,
    nodeActions,
}: AudioNodesEditorProps) {
    const [connectingColor, setConnectingColor] = React.useState<string | null>(null);

    // Sidebar (node library + save/load) slides fully off-screen to the left, like iOS
    // Picture-in-Picture's edge-dock — leaving only a small tab peeking in from that edge to
    // bring it back. The tab itself only fades in on hover while the panel is open (so it
    // doesn't clutter the canvas), but stays put once collapsed since it's then the only way
    // back. Lets people who mainly work the canvas (dragging edges, the new quick-add menu)
    // reclaim that screen space without losing the sidebar entirely.
    const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
    const [sidebarHovered, setSidebarHovered] = React.useState(false);
    const SIDEBAR_WIDTH = 288; // w-72
    const SIDEBAR_INSET = 16; // left-4

    // Same idea for the minimap — but it can only be hidden *on top of* the sidebar already
    // being hidden, not independently: the minimap sits directly under where the sidebar's
    // own bottom edge is, so hiding just the minimap while the sidebar stays up leaves an
    // awkward empty gap below the sidebar instead of reclaiming real space.
    const [minimapCollapsed, setMinimapCollapsed] = React.useState(false);
    const minimapEffectivelyCollapsed = sidebarCollapsed && minimapCollapsed;
    const MINIMAP_WIDTH = 288;
    const MINIMAP_HEIGHT = 146;
    const MINIMAP_INSET = 15; // React Flow's own default .react-flow__panel margin

    const handleConnectStart = useCallback(
        (_: unknown, params: OnConnectStartParams) => {
            const nid = params?.nodeId;
            if (!nid) { setConnectingColor(null); return; }
            const node = nodes.find(n => n.id === nid);
            setConnectingColor(node ? getNodeMeta(node.type).accentColor : null);
        },
        [nodes],
    );
    // Quick-add menu: opened either by dropping a dragged connection on empty canvas (filtered
    // to node types that could actually receive it) or by clicking/right-clicking the canvas
    // directly (the full, unfiltered node list — same one the sidebar shows).
    const [addMenu, setAddMenu] = React.useState<{
        screenPos: { x: number; y: number };
        flowPos: { x: number; y: number };
        filterTypes?: string[];
        title: string;
        connect?: { nodeId: string; handleId: string | undefined; role: HandleRole };
        topAction?: { label: string; onClick: () => void };
    } | null>(null);

    const handleConnectEnd = useCallback<OnConnectEnd>(
        (event, connectionState) => {
            setConnectingColor(null);
            // Dropped on an existing node (whether or not the attempt was a valid connection)
            // — that's the user trying to wire up something that's already there, not asking
            // for a new one, so leave it to React Flow's own connect/rejection handling.
            if (connectionState.toNode) return;
            const fromNode = connectionState.fromNode;
            const fromHandle = connectionState.fromHandle;
            if (!fromNode || !fromHandle) return;
            const role = getHandleRole(fromNode.type, fromHandle.id ?? undefined);
            const opposite = oppositeHandleRole(role);
            if (!opposite) return;
            const compatibleTypes = nodeTypesWithRole(role.endsWith("-out") ? "input" : "output", opposite);
            if (compatibleTypes.length === 0) return;

            const point = "changedTouches" in event ? event.changedTouches[0] : event;
            const screenPos = { x: point.clientX, y: point.clientY };
            const flowPos = rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? screenPos;
            setAddMenu({
                screenPos,
                flowPos,
                filterTypes: compatibleTypes,
                title: "Connect to…",
                connect: { nodeId: fromNode.id, handleId: fromHandle.id ?? undefined, role },
            });
        },
        [rfInstanceRef],
    );

    const openGeneralAddMenu = useCallback(
        (event: MouseEvent | React.MouseEvent) => {
            event.preventDefault();
            const screenPos = { x: event.clientX, y: event.clientY };
            const flowPos = rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? screenPos;
            setAddMenu({ screenPos, flowPos, title: "Add node" });
        },
        [rfInstanceRef],
    );

    // Right-click (pane, a node, or an active multi-selection) opens the same add-node menu,
    // but pins a "Group selection" quick action at the top when there's something selected —
    // whichever of the three DOM targets is actually under the cursor, since React Flow fires
    // a different callback for each and none of them alone covers "right-click anywhere while
    // something's selected."
    const openContextMenu = useCallback(
        (event: MouseEvent | React.MouseEvent, contextNodes?: Node[]) => {
            event.preventDefault();
            const screenPos = { x: event.clientX, y: event.clientY };
            const flowPos = rfInstanceRef.current?.screenToFlowPosition(screenPos) ?? screenPos;
            const selectedNodes = contextNodes ?? nodes.filter((n) => n.selected);
            const topAction = selectedNodes.length > 0
                ? {
                    label: selectedNodes.length === 1 ? "Group this node" : `Group selection (${selectedNodes.length})`,
                    onClick: () => { nodeActions.groupSelection(selectedNodes); setAddMenu(null); },
                }
                : undefined;
            setAddMenu({ screenPos, flowPos, title: "Add node", topAction });
        },
        [rfInstanceRef, nodes, nodeActions],
    );

    const handleNodeContextMenu = useCallback(
        (event: React.MouseEvent, node: Node) => {
            // Right-clicking a node that isn't part of the current selection acts on just that
            // node (the common native-context-menu convention), leaving an existing multi-node
            // selection elsewhere untouched only when the click actually lands within it.
            openContextMenu(event, node.selected ? nodes.filter((n) => n.selected) : [node]);
        },
        [openContextMenu, nodes],
    );

    const handleSelectionContextMenu = useCallback(
        (event: React.MouseEvent, selectionNodes: Node[]) => openContextMenu(event, selectionNodes),
        [openContextMenu],
    );

    const handleAddMenuPick = useCallback(
        (type: string) => {
            if (!addMenu) return;
            onAddNode(type, { position: addMenu.flowPos, connect: addMenu.connect });
            setAddMenu(null);
        },
        [addMenu, onAddNode],
    );

    // Dragging a Group node also drags whatever's inside its outline — "inside" is decided
    // once, at drag start, from which nodes' top-left corners fall within the Group's current
    // bounds (not continuously re-evaluated, so a node doesn't jump groups mid-drag). This is
    // deliberately *not* React Flow's parentId/extent nesting: that would need every other
    // piece of node-position logic in this app (duplicate, copy/paste, delete, persistence) to
    // learn about relative-vs-absolute positions. Plain "move these other nodes by the same
    // delta" gets the requested behaviour without any of that blast radius.
    const groupDragRef = React.useRef<{
        groupId: string;
        startPos: { x: number; y: number };
        members: Array<{ id: string; startPos: { x: number; y: number } }>;
    } | null>(null);

    const handleNodeDragStart = useCallback(
        (_: unknown, node: Node) => {
            if (node.type !== "group") return;
            const gw = node.width ?? node.measured?.width ?? 0;
            const gh = node.height ?? node.measured?.height ?? 0;
            const members = nodes
                .filter((n) => n.id !== node.id && n.type !== "group"
                    && n.position.x >= node.position.x && n.position.x <= node.position.x + gw
                    && n.position.y >= node.position.y && n.position.y <= node.position.y + gh)
                .map((n) => ({ id: n.id, startPos: { ...n.position } }));
            groupDragRef.current = { groupId: node.id, startPos: { ...node.position }, members };
        },
        [nodes],
    );

    const handleNodeDrag = useCallback(
        (_: unknown, node: Node) => {
            const drag = groupDragRef.current;
            if (!drag || drag.groupId !== node.id || drag.members.length === 0) return;
            const dx = node.position.x - drag.startPos.x;
            const dy = node.position.y - drag.startPos.y;
            setNodes((nds) => nds.map((n) => {
                const member = drag.members.find((m) => m.id === n.id);
                if (!member) return n;
                return { ...n, position: { x: member.startPos.x + dx, y: member.startPos.y + dy } };
            }));
        },
        [setNodes],
    );

    const handleNodeDragStop = useCallback(() => {
        groupDragRef.current = null;
    }, []);

    // Keyboard shortcuts
    useEditorKeyboard({
        getSelectedGraph: nodeActions.getSelectedGraph,
        duplicateGraph: nodeActions.duplicateGraph,
        duplicateSelection: nodeActions.duplicateSelection,
        clipboardRef: nodeActions.clipboardRef,
    });

    // Fit view once on load
    const { fitView } = useReactFlow();
    const nodesInitialized = useNodesInitialized();

    React.useEffect(() => {
        // left: 380px clears the 288px sidebar + margins/padding. We use a number here
        // since the offset is handled by the container padding or CSS instead of fitView
        fitView({
            padding: 0.2,
            duration: 0,
            maxZoom: 1,
        });
    }, [nodesInitialized, nodes.length, fitView]);

    // Web MIDI integration
    useMidiAccess(nodeActions.nodesRef, () => { /* this usually setNodes, but useMidiAccess needs refactor or skip */ }, (s, e) => audioManager.sendMIDI(s, e));

    return (
        <AudioManagerProvider manager={audioManager}>
            <div className="h-screen w-screen relative bg-gray-900 overflow-hidden select-none">
                {!audioInitialized && (
                    <div className="absolute inset-0 z-[60] flex items-center justify-center bg-gray-900/70 backdrop-blur-xl">
                        <div className="bg-gray-800 border border-gray-700 rounded-xl p-6 shadow-xl max-w-sm w-[90%] text-center">
                            <h2 className="title-font text-lg text-white mb-2">
                                Initialize Audio
                            </h2>
                            <p className="text-sm text-gray-300 mb-4">
                                Click to start the audio engine (required by browser
                                autoplay policies).
                            </p>
                            <button
                                onClick={() => {
                                    void initializeAudio();
                                }}
                                className="px-4 py-2 rounded-lg font-medium bg-purple-600 hover:bg-purple-700 text-white w-full shadow"
                            >
                                Start Audio
                            </button>
                        </div>
                    </div>
                )}
                <div className="absolute inset-0">
                    <ConnectedParamsProvider edges={edges}>
                        <ReactFlow
                            nodes={nodes}
                            edges={edges}
                            edgeTypes={edgeTypes}
                            defaultEdgeOptions={{ type: 'gradient' }}
                            onNodesChange={onNodesChange}
                            onEdgesChange={onEdgesChange}
                            onConnect={onConnect}
                            onConnectStart={handleConnectStart}
                            onConnectEnd={handleConnectEnd}
                            onNodeDragStart={handleNodeDragStart}
                            onNodeDrag={handleNodeDrag}
                            onNodeDragStop={handleNodeDragStop}
                            onPaneClick={openGeneralAddMenu}
                            onPaneContextMenu={openContextMenu}
                            onNodeContextMenu={handleNodeContextMenu}
                            onSelectionContextMenu={handleSelectionContextMenu}
                            connectionLineStyle={
                                connectingColor
                                    ? { stroke: connectingColor, strokeWidth: 2 }
                                    : { stroke: "#555", strokeWidth: 2 }
                            }
                            nodeTypes={nodeTypes}
                            minZoom={0.03}
                            maxZoom={3}
                            className="react-flow-dark h-full w-full"
                            isValidConnection={isValidConnection}
                            onInit={(instance) => {
                                rfInstanceRef.current = instance;
                            }}
                            proOptions={{
                                hideAttribution: true
                            }}
                        >
                            <MiniMap
                                className="react-flow-minimap-dark !top-auto !right-auto bg-gray-800/80 backdrop-blur-md rounded-xl border border-gray-700/80 transition-transform duration-300 ease-in-out"
                                style={{
                                    width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT, strokeLinejoin: "round",
                                    transform: minimapEffectivelyCollapsed ? `translateX(-${MINIMAP_WIDTH + MINIMAP_INSET * 2}px)` : undefined,
                                }}
                                nodeBorderRadius={24}
                                nodeStrokeWidth={0}
                                nodeStrokeColor="transparent"
                                nodeColor={(node) => {
                                    return getNodeMeta(node.type).accentColor;
                                }}
                                maskColor="rgba(17, 24, 39, 0.6)"
                                maskStrokeColor="transparent"
                                maskStrokeWidth={0}
                                pannable
                                zoomable
                                offsetScale={0}
                            />
                            <Background
                                variant={BackgroundVariant.Dots}
                                gap={12}
                                size={1}
                                className="bg-gray-900"
                            />
                        </ReactFlow>
                    </ConnectedParamsProvider>
                </div>
                <TransportPill audioManager={audioManager} />

                {/* Peeking tab to bring the minimap back — only shown once the sidebar is
                    itself collapsed (see minimapEffectivelyCollapsed above); with the sidebar
                    up, the minimap always shows and this toggle has nothing useful to do. */}
                {sidebarCollapsed && (
                    <button
                        type="button"
                        onClick={() => setMinimapCollapsed((c) => !c)}
                        aria-label={minimapEffectivelyCollapsed ? "Show minimap" : "Hide minimap"}
                        title={minimapEffectivelyCollapsed ? "Show minimap" : "Hide minimap"}
                        className="absolute z-40 flex items-center justify-center w-5 h-9 rounded-r-md bg-gray-800/90 backdrop-blur-md border border-l-0 border-gray-700/80 text-gray-400 hover:text-white hover:bg-gray-700 shadow transition-[left] duration-300 ease-in-out"
                        style={{
                            bottom: MINIMAP_INSET + MINIMAP_HEIGHT / 2 - 18,
                            left: minimapEffectivelyCollapsed ? 0 : MINIMAP_INSET + MINIMAP_WIDTH,
                        }}
                    >
                        {minimapEffectivelyCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
                    </button>
                )}

                <div
                    className="absolute top-4 left-4 bottom-44 z-50 w-72 flex flex-col pointer-events-auto gap-4 transition-transform duration-300 ease-in-out"
                    style={{ transform: sidebarCollapsed ? `translateX(-${SIDEBAR_WIDTH + SIDEBAR_INSET * 2}px)` : undefined }}
                    onMouseEnter={() => setSidebarHovered(true)}
                    onMouseLeave={() => setSidebarHovered(false)}
                >
                    <SidebarHeaderInfo />
                    <SaveLoadPanel
                        onSaveZip={persistence.handleSaveZipClick}
                        onLoadObject={persistence.handleLoadFromObject}
                        onLoadZipFile={persistence.handleLoadZipFile}
                        onLoadDefault={persistence.handleLoadDefault}
                    />
                    <div className="bg-gray-800/80 backdrop-blur-md rounded-xl shadow border border-gray-700/80 flex-1 overflow-hidden flex flex-col">
                        <NodeLibrary onAddNode={onAddNode} />
                    </div>
                </div>

                {/* Sidebar's own peeking tab — same gap-4 (16px) rhythm the panel's own
                    stacked items use, sitting just past its right edge while open; once
                    collapsed it moves to the left screen edge where the sidebar now peeks
                    in from, staying visible (it's the only way to bring the sidebar back). */}
                <button
                    type="button"
                    onClick={() => setSidebarCollapsed((c) => !c)}
                    onMouseEnter={() => setSidebarHovered(true)}
                    onMouseLeave={() => setSidebarHovered(false)}
                    aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
                    title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
                    className={`absolute z-50 flex items-center justify-center w-6 h-12 rounded-r-lg bg-gray-800/90 backdrop-blur-md border border-l-0 border-gray-700/80 text-gray-300 hover:text-white hover:bg-gray-700 shadow-lg transition-[left,opacity] duration-300 ease-in-out -translate-y-1/2 ${sidebarCollapsed || sidebarHovered ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
                        }`}
                    style={{
                        // Flush against the sidebar's own right border (a 1px overlap so the
                        // seam between them disappears) rather than floating with a gap-4 gap
                        // past it — it should read as a tab attached to the panel, not a
                        // separate floating pill next to it.
                        left: sidebarCollapsed ? 0 : SIDEBAR_INSET + SIDEBAR_WIDTH - 1,
                        // The sidebar's own vertical center (it spans top-4..bottom-44, not the
                        // full viewport) — top-1/2 alone centers against the whole screen instead
                        // and reads as visibly offset from the panel it's supposed to sit beside.
                        top: `calc(50% - ${(176 - 16) / 2}px)`,
                    }}
                >
                    {sidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                </button>

                {addMenu && (
                    <AddNodeMenu
                        screenPos={addMenu.screenPos}
                        filterTypes={addMenu.filterTypes}
                        title={addMenu.title}
                        topAction={addMenu.topAction}
                        onPick={handleAddMenuPick}
                        onClose={() => setAddMenu(null)}
                    />
                )}
            </div>
        </AudioManagerProvider>
    );
}
