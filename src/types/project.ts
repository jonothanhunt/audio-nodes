import type { Viewport } from "@xyflow/react";

export interface SavedNode {
    id: string;
    type?: string;
    position: { x: number; y: number };
    data?: Record<string, unknown>;
    /** Resized dimensions (Notes, Group) — omitted for nodes that size to their content. */
    width?: number;
    height?: number;
    /** Painted below normal (zIndex 0) nodes — used by Group so it reads as an underlay. */
    zIndex?: number;
}

export interface SavedEdge {
    id?: string;
    source: string;
    target: string;
    sourceHandle?: string;
    targetHandle?: string;
}

export interface ProjectSaveFile {
    version: number;
    createdAt?: string;
    nodes: SavedNode[];
    edges: SavedEdge[];
    viewport?: Viewport;
    transport?: { bpm?: number };
}
