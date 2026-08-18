"use client";

import React from "react";
import type { Edge, Node, ReactFlowInstance, Viewport } from "@xyflow/react";
import type { ProjectSaveFile } from "@/types/project";
import { isRecord } from "@/utils/utils";
import { buildProjectZip, importProjectZip, InvalidProjectZipError } from "@core-audio/client/audio/ProjectZip";

const LOCAL_STORAGE_KEY = "audionodes:lastProject";

function stripNodeData(
    data: Record<string, unknown> | undefined,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data || {})) {
        if (typeof v === "function") continue;
        if (k.startsWith("on")) continue;
        out[k] = v as unknown;
    }
    return out;
}

export function useProjectPersistence(
    nodes: Node[],
    edges: Edge[],
    setNodes: React.Dispatch<React.SetStateAction<Node[]>>,
    setEdges: React.Dispatch<React.SetStateAction<Edge[]>>,
    rfInstanceRef: React.MutableRefObject<ReactFlowInstance | null>,
    reattachHandlers: (
        data: Record<string, unknown> | undefined,
    ) => Record<string, unknown>,
) {
    const makeSaveObject = React.useCallback((): ProjectSaveFile => {
        const viewport = rfInstanceRef.current?.getViewport();
        // Attempt to read global BPM from window (TransportPill drives audioManager which holds bpm)
        let transportBpm: number | undefined;
        try {
            const win = window as unknown as { __audioNodesTransportBpm?: number };
            transportBpm = win.__audioNodesTransportBpm;
        } catch { }
        return {
            version: 1,
            createdAt: new Date().toISOString(),
            nodes: nodes.map((n) => ({
                id: n.id,
                type: n.type,
                position: n.position,
                data: stripNodeData(n.data as Record<string, unknown>),
            })),
            edges: edges.map((e) => ({
                id:
                    e.id ||
                    `${e.source}-${e.sourceHandle || "out"}->${e.target}-${e.targetHandle || "in"
                    }`,
                source: e.source,
                target: e.target,
                sourceHandle: e.sourceHandle || undefined,
                targetHandle: e.targetHandle || undefined,
            })),
            viewport,
            transport: transportBpm ? { bpm: transportBpm } : undefined,
        };
    }, [nodes, edges, rfInstanceRef]);

    const downloadJSON = React.useCallback((obj: unknown, filename: string) => {
        const blob = new Blob([JSON.stringify(obj, null, 2)], {
            type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }, []);

    const handleSaveClick = React.useCallback(() => {
        const save = makeSaveObject();
        const ts = new Date().toISOString().replace(/[:.]/g, "-");
        downloadJSON(save, `audionodes-${ts}.json`);
    }, [makeSaveObject, downloadJSON]);

    const downloadBytes = React.useCallback((bytes: Uint8Array, filename: string, mimeType: string) => {
        const blob = new Blob([bytes as BlobPart], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }, []);

    /**
     * Save as a self-contained `.zip`: the same project.json a plain Save produces, plus
     * every audio asset any Sampler node references — what actually makes a project
     * portable to a different machine/browser (see ProjectZip.ts). Plain JSON export
     * already round-trips a Sampler's structure fine; it just can't carry the audio itself.
     */
    const handleSaveZipClick = React.useCallback(async () => {
        const save = makeSaveObject();
        const { bytes, missingAssetIds } = await buildProjectZip(save);
        const ts = new Date().toISOString().replace(/[:.]/g, "-");
        downloadBytes(bytes, `audionodes-${ts}.zip`, "application/zip");
        if (missingAssetIds.length) {
            // Matches this codebase's existing precedent for a one-off warning
            // (useNodeActions.ts) rather than introducing a toast system for one case.
            alert(
                `Saved, but ${missingAssetIds.length} sample${missingAssetIds.length === 1 ? "" : "s"} could not be included — the audio isn't available in this browser (e.g. a starter sound that failed to load). The project will open, but those Sampler nodes will need their audio re-added.`,
            );
        }
    }, [makeSaveObject, downloadBytes]);

    const handleLoadFromObject = React.useCallback(
        (obj: unknown, options?: { ignoreViewport?: boolean }) => {
            if (!isRecord(obj)) return false;
            const maybe = obj as Partial<ProjectSaveFile>;
            const rawNodes = Array.isArray(maybe.nodes) ? maybe.nodes : [];
            const rawEdges = Array.isArray(maybe.edges) ? maybe.edges : [];

            const loadedNodes: Node[] = rawNodes.map((n) => {
                const rawData = (n.data || {}) as Record<string, unknown>;
                return {
                    id: String(n.id),
                    type: n.type,
                    position: n.position || { x: 0, y: 0 },
                    data: reattachHandlers(rawData),
                } as Node;
            });

            const loadedEdges: Edge[] = rawEdges.map((e) => ({
                id:
                    e.id ||
                    `${e.source}-${e.sourceHandle || "out"}->${e.target}-${e.targetHandle || "in"
                    }`,
                source: String(e.source),
                target: String(e.target),
                sourceHandle: e.sourceHandle,
                targetHandle: e.targetHandle,
            }));

            setNodes(loadedNodes);
            setEdges(loadedEdges);

            // Restore viewport if present
            if (maybe.viewport && rfInstanceRef.current && !options?.ignoreViewport) {
                const v = maybe.viewport as Viewport;
                rfInstanceRef.current.setViewport(
                    { x: v.x || 0, y: v.y || 0, zoom: v.zoom || 1 },
                    { duration: 0 },
                );
            }
            // Apply transport BPM if present
            try {
                if (maybe.transport && typeof maybe.transport.bpm === "number") {
                    const win = window as unknown as { __audioNodesTransportBpm?: number };
                    win.__audioNodesTransportBpm = maybe.transport.bpm;
                }
            } catch { }
            return true;
        },
        [setNodes, setEdges, reattachHandlers, rfInstanceRef],
    );

    const handleLoadFile = React.useCallback(
        (file: File) => {
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const obj = JSON.parse(
                        String(reader.result || "{}"),
                    ) as unknown;
                    handleLoadFromObject(obj);
                } catch (err) {
                    console.error("Failed to parse project file:", err);
                }
            };
            reader.readAsText(file);
        },
        [handleLoadFromObject],
    );

    /**
     * Load a project from a portable `.zip`. Restores every bundled asset into the local
     * asset store *before* touching graph state, so by the time Sampler nodes mount with
     * their `zones` metadata, the audio those zones reference is already present locally —
     * the same store SamplerNode's own rehydrate-on-mount effect reads from.
     */
    const handleLoadZipFile = React.useCallback(
        async (file: File, options?: { ignoreViewport?: boolean }) => {
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const { project } = await importProjectZip(bytes);
                handleLoadFromObject(project, options);
            } catch (err) {
                if (err instanceof InvalidProjectZipError) {
                    alert(`Could not open this .zip: ${err.message}`);
                } else {
                    console.error("Failed to import project zip:", err);
                    alert("Failed to import the project .zip. See the console for details.");
                }
            }
        },
        [handleLoadFromObject],
    );

    const onDropProjectFile: React.DragEventHandler<HTMLDivElement> =
        React.useCallback(
            (e) => {
                e.preventDefault();
                e.stopPropagation();
                const file = e.dataTransfer?.files?.[0];
                if (!file) return;
                if (file.type === "application/json" || file.name.endsWith(".json")) {
                    handleLoadFile(file);
                } else if (
                    file.type === "application/zip" ||
                    file.type === "application/x-zip-compressed" ||
                    file.name.endsWith(".zip")
                ) {
                    void handleLoadZipFile(file);
                }
            },
            [handleLoadFile, handleLoadZipFile],
        );

    const onDragOverProjectFile: React.DragEventHandler<HTMLDivElement> =
        React.useCallback((e) => {
            e.preventDefault();
        }, []);

    // Local Storage persistence
    const saveToLocalStorage = React.useCallback(() => {
        try {
            const save = makeSaveObject();
            localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(save));
            return true;
        } catch {
            return false;
        }
    }, [makeSaveObject]);

    // Debounced autosave when nodes/edges change
    React.useEffect(() => {
        const h = setTimeout(() => {
            saveToLocalStorage();
        }, 300);
        return () => clearTimeout(h);
    }, [nodes, edges, saveToLocalStorage]);

    const loadFromLocalStorage = React.useCallback((options?: { ignoreViewport?: boolean }) => {
        try {
            const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
            if (!raw) return false;
            const obj = JSON.parse(raw);
            return handleLoadFromObject(obj, options);
        } catch {
            return false;
        }
    }, [handleLoadFromObject]);

    const handleLoadDefault = React.useCallback(async (options?: { ignoreViewport?: boolean }) => {
        const candidates = [
            "/projects/default-project.json",
            "/default-project.json",
        ];
        for (const url of candidates) {
            try {
                const res = await fetch(`${url}?v=${Date.now()}`);
                if (!res.ok) continue;
                const json = await res.json();
                handleLoadFromObject(json as unknown, options);
                return true;
            } catch {
                // try next
            }
        }
        return false;
    }, [handleLoadFromObject]);

    return {
        makeSaveObject,
        handleSaveClick,
        handleSaveZipClick,
        handleLoadFromObject,
        handleLoadFile,
        handleLoadZipFile,
        onDropProjectFile,
        onDragOverProjectFile,
        // new
        saveToLocalStorage,
        loadFromLocalStorage,
        handleLoadDefault,
    } as const;
}
