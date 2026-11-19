"use client";
import React from "react";
import { RefreshCw, Trash2, Repeat, Repeat1 } from "lucide-react";
import { NodeShell } from "@/components/editor/NodeShell";
import { NodeSpec } from "@/components/editor/types";
import { useAudioManager } from "@core-audio/client/AudioManagerContext";
import {
    AssetMissingError,
    buildZoneFromUrl,
    buildZonesFromFiles,
    rehydrateZones,
    type ResolvedZone,
    type ZoneMetadata,
} from "@core-audio/client/audio/SampleZoneBuilder";
import { midiToNoteName, noteNameToMidi } from "@core-audio/client/audio/NoteNames";
import { STARTER_SOUNDS } from "@core-audio/client/assets/StarterSounds";

// ─── Spec ────────────────────────────────────────────────────────────────────

export const spec: NodeSpec = {
    type: "sampler",
    inputs: [{ id: "midi", role: "midi-in", label: "MIDI In" }],
    outputs: [{ id: "output", role: "audio-out", label: "Audio Out" }],
    params: [
        { key: "attack", kind: "number", default: 0.001, min: 0, step: 0.001, label: "Attack" },
        { key: "decay", kind: "number", default: 0.05, min: 0, step: 0.001, label: "Decay" },
        { key: "sustain", kind: "number", default: 1, min: 0, max: 1, step: 0.01, label: "Sustain" },
        { key: "release", kind: "number", default: 0.05, min: 0, step: 0.001, label: "Release" },
        { key: "cutoff", kind: "number", default: 20000, min: 20, max: 20000, step: 1, label: "Cutoff", badge: "Hz" },
        { key: "resonance", kind: "number", default: 0, min: 0, max: 1, step: 0.01, label: "Resonance" },
        { key: "gain", kind: "number", default: 0.8, min: 0, max: 2, step: 0.01, label: "Gain" },
    ],
    help: {
        description:
            "Sample playback pitched by MIDI note. Drop one audio file in and it's playable across the whole keyboard, correctly pitched — or drop several note-named files (e.g. \"C4.wav\") for a real multi-sample instrument. Drag the waveform's edge handles to crop, and toggle Loop to repeat the cropped region for as long as a note is held.",
        inputs: [
            { name: "MIDI In", description: "Incoming MIDI note events." },
            { name: "Attack/Decay/Sustain/Release", description: "Amplitude envelope, applied on top of the recording." },
            { name: "Cutoff/Resonance", description: "Filter frequency and resonance." },
            { name: "Gain", description: "Output level." },
        ],
        outputs: [{ name: "Audio Out", description: "Sampled audio output." }],
    },
};

// ─── Types ───────────────────────────────────────────────────────────────────

interface SamplerNodeData {
    zones?: ZoneMetadata[];
    attack?: number;
    decay?: number;
    sustain?: number;
    release?: number;
    gain?: number;
    cutoff?: number;
    resonance?: number;
    onParameterChange: (nodeId: string, key: string, value: unknown) => void;
    [k: string]: unknown;
}
interface SamplerNodeProps { id: string; selected?: boolean; data: SamplerNodeData; }

type Status = "empty" | "loading" | "ready" | "error";

/** Both crop handles collapsing onto (or crossing) each other would leave nothing to play —
 * keep at least this much of the sample between them. */
const MIN_CROP_GAP = 0.01;

// ─── Waveform + crop editor ─────────────────────────────────────────────────

/**
 * The waveform display doubles as a trim editor: drag either edge handle to crop the
 * playback region (dimmed = cropped out), GarageBand-Quick-Sampler style. Dragging only
 * updates the visual position live — committing to the worklet + persisted metadata happens
 * once on release, so scrubbing doesn't spam the audio thread with zone rebuilds.
 */
function WaveformCropEditor({
    pcm,
    startFrac,
    endFrac,
    onCropCommit,
}: {
    pcm: Float32Array;
    startFrac: number;
    endFrac: number;
    onCropCommit: (startFrac: number, endFrac: number) => void;
}) {
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const width = 320;
    const height = 72;

    const [live, setLive] = React.useState({ start: startFrac, end: endFrac });
    const liveRef = React.useRef(live);
    React.useEffect(() => { liveRef.current = live; }, [live]);
    const dragModeRef = React.useRef<"start" | "end" | "move" | null>(null);
    // Anchor for a "move" drag: the crop window's width stays fixed, both edges shift by the
    // same delta — recorded once at drag start so the window doesn't jump to the pointer.
    const moveAnchorRef = React.useRef<{ grabFrac: number; start: number; end: number } | null>(null);

    // Follow external changes (e.g. rehydration on load) whenever nothing is actively
    // being dragged — while dragging, our own live state is the source of truth.
    React.useEffect(() => {
        if (dragModeRef.current) return;
        setLive({ start: startFrac, end: endFrac });
    }, [startFrac, endFrac]);

    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        ctx.clearRect(0, 0, width, height);
        if (pcm.length === 0) return;

        const mid = height / 2;
        const samplesPerCol = Math.max(1, Math.floor(pcm.length / width));
        ctx.strokeStyle = "rgba(148, 163, 184, 0.9)"; // slate-400
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x < width; x++) {
            const start = x * samplesPerCol;
            const end = Math.min(pcm.length, start + samplesPerCol);
            let min = 0;
            let max = 0;
            for (let i = start; i < end; i++) {
                const v = pcm[i];
                if (v < min) min = v;
                if (v > max) max = v;
            }
            ctx.moveTo(x + 0.5, mid + min * mid);
            ctx.lineTo(x + 0.5, mid + max * mid);
        }
        ctx.stroke();
    }, [pcm]);

    const fracFromClientX = React.useCallback((clientX: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0) return 0;
        return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    }, []);

    const beginDrag = React.useCallback(
        (which: "start" | "end") => (e: React.PointerEvent) => {
            e.preventDefault();
            e.stopPropagation();
            dragModeRef.current = which;
            (e.target as Element).setPointerCapture(e.pointerId);
        },
        [],
    );

    const beginMove = React.useCallback(
        (e: React.PointerEvent) => {
            e.preventDefault();
            e.stopPropagation();
            dragModeRef.current = "move";
            moveAnchorRef.current = { grabFrac: fracFromClientX(e.clientX), start: liveRef.current.start, end: liveRef.current.end };
            (e.target as Element).setPointerCapture(e.pointerId);
        },
        [fracFromClientX],
    );

    const onPointerMove = React.useCallback(
        (e: React.PointerEvent) => {
            const mode = dragModeRef.current;
            if (!mode) return;
            const frac = fracFromClientX(e.clientX);
            if (mode === "move") {
                const anchor = moveAnchorRef.current;
                if (!anchor) return;
                const width = anchor.end - anchor.start;
                const delta = Math.max(-anchor.start, Math.min(frac - anchor.grabFrac, 1 - anchor.end));
                setLive({ start: anchor.start + delta, end: anchor.start + delta + width });
                return;
            }
            setLive((prev) =>
                mode === "start"
                    ? { ...prev, start: Math.min(frac, prev.end - MIN_CROP_GAP) }
                    : { ...prev, end: Math.max(frac, prev.start + MIN_CROP_GAP) },
            );
        },
        [fracFromClientX],
    );

    const endDrag = React.useCallback(
        (e: React.PointerEvent) => {
            if (!dragModeRef.current) return;
            dragModeRef.current = null;
            moveAnchorRef.current = null;
            try { (e.target as Element).releasePointerCapture(e.pointerId); } catch { }
            onCropCommit(liveRef.current.start, liveRef.current.end);
        },
        [onCropCommit],
    );

    const startPct = live.start * 100;
    const endPct = live.end * 100;

    return (
        <div
            ref={containerRef}
            className="nodrag nowheel relative w-full rounded bg-black/30 overflow-hidden select-none touch-none"
            style={{ height }}
            onPointerMove={onPointerMove}
        >
            <canvas ref={canvasRef} width={width} height={height} className="absolute inset-0 w-full h-full" />

            {/* Dimmed cropped-out regions */}
            {startPct > 0 && (
                <div className="absolute inset-y-0 left-0 bg-black/65" style={{ width: `${startPct}%` }} />
            )}
            {endPct < 100 && (
                <div className="absolute inset-y-0 right-0 bg-black/65" style={{ width: `${100 - endPct}%` }} />
            )}

            {/* Move region: drag anywhere in the selected (undimmed) middle to shift both
                handles together, keeping the crop width fixed — rendered before the edge
                handles below so their own hit areas still win right at the boundary. */}
            <div
                className="nodrag absolute inset-y-0 cursor-grab active:cursor-grabbing"
                style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }}
                onPointerDown={beginMove}
                onPointerUp={endDrag}
                title="Drag to move the whole selection"
            />

            {/* Start handle */}
            <div
                className="absolute inset-y-0 flex items-start justify-center w-4 -ml-2 cursor-ew-resize group"
                style={{ left: `${startPct}%` }}
                onPointerDown={beginDrag("start")}
                onPointerUp={endDrag}
                title="Drag to trim the start"
            >
                <div className="w-[3px] h-full bg-violet-400 group-hover:bg-violet-300 group-active:bg-violet-300" />
                <div className="absolute top-0 w-3 h-3 rounded-sm bg-violet-400 group-hover:bg-violet-300 group-active:bg-violet-300" />
            </div>

            {/* End handle */}
            <div
                className="absolute inset-y-0 flex items-start justify-center w-4 -ml-2 cursor-ew-resize group"
                style={{ left: `${endPct}%` }}
                onPointerDown={beginDrag("end")}
                onPointerUp={endDrag}
                title="Drag to trim the end"
            >
                <div className="w-[3px] h-full bg-violet-400 group-hover:bg-violet-300 group-active:bg-violet-300" />
                <div className="absolute top-0 w-3 h-3 rounded-sm bg-violet-400 group-hover:bg-violet-300 group-active:bg-violet-300" />
            </div>
        </div>
    );
}

// ─── Node ────────────────────────────────────────────────────────────────────

export default function SamplerNode({ id, data, selected }: SamplerNodeProps) {
    const { onParameterChange } = data;
    const audioManager = useAudioManager();
    const fileInputRef = React.useRef<HTMLInputElement | null>(null);

    const [zones, setZones] = React.useState<ResolvedZone[]>([]);
    const [status, setStatus] = React.useState<Status>("empty");
    const [error, setError] = React.useState<string | null>(null);
    const [dragOver, setDragOver] = React.useState(false);

    // Guards the rehydrate-on-mount effect against re-firing off of metadata *we* just wrote
    // (every zone-loading path below persists metadata via onParameterChange, which changes
    // `data.zones`'s identity and would otherwise trigger the effect again immediately).
    const lastPersistedSignatureRef = React.useRef<string | null>(null);

    const toWorkletZones = (list: ResolvedZone[]) =>
        list.map((z) => ({
            pcm: z.pcm, sampleRate: z.sampleRate,
            rootMidi: z.rootMidi, lowMidi: z.lowMidi, highMidi: z.highMidi,
            startFrac: z.startFrac, endFrac: z.endFrac, loop: z.loop,
        }));

    const toMetadata = (list: ResolvedZone[]): ZoneMetadata[] =>
        list.map((z) => ({
            assetId: z.assetId, name: z.name,
            rootMidi: z.rootMidi, lowMidi: z.lowMidi, highMidi: z.highMidi,
            startFrac: z.startFrac, endFrac: z.endFrac, loop: z.loop,
        }));

    const persistAndSend = React.useCallback(
        (next: ResolvedZone[]) => {
            setZones(next);
            audioManager.loadSamplerZones(id, toWorkletZones(next));
            const metadata = toMetadata(next);
            lastPersistedSignatureRef.current = JSON.stringify(metadata);
            onParameterChange(id, "zones", metadata);
            setStatus(next.length ? "ready" : "empty");
        },
        [id, audioManager, onParameterChange],
    );

    // Rehydrate from the asset store whenever this node mounts (or loads) with zones already
    // referenced but not yet sent to the worklet this session — a fresh page load, or opening
    // a saved project.
    React.useEffect(() => {
        const metadata = data.zones;
        if (!metadata || metadata.length === 0) return;
        const signature = JSON.stringify(metadata);
        if (signature === lastPersistedSignatureRef.current) return; // it's what we just sent

        let cancelled = false;
        setStatus("loading");
        setError(null);
        rehydrateZones(metadata)
            .then((resolved) => {
                if (cancelled) return;
                // Written only on success, after the async work — not before it starts.
                // Writing it eagerly would, under React Strict Mode's dev-only double-invoke,
                // have the first (soon-cancelled) invocation's synchronous write block the
                // second (real) invocation's guard check before it ever calls rehydrateZones,
                // leaving status stuck at "loading" forever.
                lastPersistedSignatureRef.current = signature;
                setZones(resolved);
                audioManager.loadSamplerZones(id, toWorkletZones(resolved));
                setStatus("ready");
            })
            .catch((err) => {
                if (cancelled) return;
                if (err instanceof AssetMissingError) {
                    setError(`"${err.assetName}" isn't available in this browser. Re-upload it, or import the project's .zip to restore its assets.`);
                } else {
                    setError(err instanceof Error ? err.message : String(err));
                }
                setStatus("error");
            });
        return () => { cancelled = true; };
    }, [data.zones, id, audioManager]);

    const handleFiles = React.useCallback(
        async (fileList: FileList | File[]) => {
            const files = Array.from(fileList).filter((f) => f.type.startsWith("audio/") || /\.(wav|mp3|flac|ogg|m4a|aiff?)$/i.test(f.name));
            if (!files.length) return;
            setStatus("loading");
            setError(null);
            try {
                const resolved = await buildZonesFromFiles(files);
                persistAndSend(resolved);
            } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
                setStatus("error");
            }
        },
        [persistAndSend],
    );

    const handleStarterSound = React.useCallback(
        async (soundId: string) => {
            const sound = STARTER_SOUNDS.find((s) => s.id === soundId);
            if (!sound) return;
            setStatus("loading");
            setError(null);
            try {
                const zone = await buildZoneFromUrl(sound.url, sound.name, sound.rootMidi);
                persistAndSend([zone]);
            } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
                setStatus("error");
            }
        },
        [persistAndSend],
    );

    const handleClear = React.useCallback(() => {
        persistAndSend([]);
        setError(null);
    }, [persistAndSend]);

    const handleRootOverride = React.useCallback(
        (zoneIndex: number, noteName: string) => {
            const midi = noteNameToMidi(noteName);
            if (midi === null) return;
            const next = zones.map((z, i) => (i === zoneIndex ? { ...z, rootMidi: midi } : z));
            persistAndSend(next);
        },
        [zones, persistAndSend],
    );

    const handleCropCommit = React.useCallback(
        (zoneIndex: number, startFrac: number, endFrac: number) => {
            const next = zones.map((z, i) => (i === zoneIndex ? { ...z, startFrac, endFrac } : z));
            persistAndSend(next);
        },
        [zones, persistAndSend],
    );

    const handleToggleLoop = React.useCallback(
        (zoneIndex: number) => {
            const next = zones.map((z, i) => (i === zoneIndex ? { ...z, loop: !z.loop } : z));
            persistAndSend(next);
        },
        [zones, persistAndSend],
    );

    const onDrop = React.useCallback(
        (e: React.DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(false);
            if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
        },
        [handleFiles],
    );

    const content = (
        <div className="flex flex-col gap-2.5 min-w-[340px]">
            {status === "empty" && (
                <div
                    onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-3 py-6 text-center cursor-pointer transition-colors ${dragOver ? "border-violet-400 bg-violet-500/10" : "border-gray-600 hover:border-gray-500"
                        }`}
                >
                    <span className="text-xs text-gray-300">Drop audio file(s), or click to browse</span>
                    <span className="text-[10px] text-gray-500">One file auto-scales across the keyboard. Several note-named files (e.g. C4.wav) build a multi-sample instrument.</span>
                </div>
            )}

            {status === "loading" && (
                <div className="flex items-center gap-2 rounded-lg border border-gray-700 px-3 py-4 justify-center">
                    <div className="w-3.5 h-3.5 border-2 border-white/20 border-t-white/70 rounded-full animate-spin" />
                    <span className="text-[10px] text-gray-400">Loading…</span>
                </div>
            )}

            {status === "error" && (
                <div className="flex flex-col gap-1.5 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2">
                    <span className="text-[10px] text-red-300 leading-tight">{error}</span>
                    <button
                        onClick={() => { setStatus(zones.length ? "ready" : "empty"); setError(null); }}
                        className="self-start text-[10px] text-gray-300 hover:text-white underline"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {status === "ready" && (
                <div className="flex flex-col gap-2.5">
                    {zones.map((z, i) => (
                        <div key={z.assetId + i} className="flex flex-col gap-1.5 rounded-lg border border-gray-700 bg-black/20 px-2.5 py-2">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] text-gray-200 truncate" title={z.name}>{z.name}</span>
                                <input
                                    type="text"
                                    defaultValue={midiToNoteName(z.rootMidi)}
                                    onBlur={(e) => handleRootOverride(i, e.target.value)}
                                    className="nodrag w-14 shrink-0 bg-gray-800 border border-gray-600 rounded px-1 py-0.5 text-[10px] text-white text-center"
                                    title="Root note — edit if the auto-detected pitch is wrong"
                                />
                            </div>

                            <WaveformCropEditor
                                pcm={z.pcm}
                                startFrac={z.startFrac}
                                endFrac={z.endFrac}
                                onCropCommit={(startFrac, endFrac) => handleCropCommit(i, startFrac, endFrac)}
                            />

                            <div className="flex items-center justify-between gap-2">
                                <button
                                    onClick={() => handleToggleLoop(i)}
                                    className={`nodrag flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium border transition-colors ${z.loop
                                        ? "bg-violet-500/20 border-violet-400 text-violet-200"
                                        : "bg-gray-800 border-gray-700 text-gray-300 hover:border-gray-500"
                                        }`}
                                    title={z.loop ? "Repeats for as long as the note is held — click for one-shot" : "Plays once and stops — click to repeat while held"}
                                >
                                    {z.loop ? <Repeat className="w-3 h-3" /> : <Repeat1 className="w-3 h-3" />}
                                    {z.loop ? "Loop" : "One-shot"}
                                </button>
                                {(z.startFrac > 0 || z.endFrac < 1) && (
                                    <span className="text-[9px] text-gray-500">
                                        cropped to {Math.round((z.endFrac - z.startFrac) * 100)}%
                                    </span>
                                )}
                            </div>

                            {zones.length > 1 && (
                                <span className="text-[9px] text-gray-500">
                                    {midiToNoteName(z.lowMidi)}–{midiToNoteName(z.highMidi)}
                                    {z.rootSource === "detected" && " · pitch detected"}
                                    {z.rootSource === "default" && " · default root, please check"}
                                </span>
                            )}
                        </div>
                    ))}
                    <div className="flex gap-2">
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            className="nodrag flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium bg-gray-800 border border-gray-700 text-gray-200 hover:border-violet-400 hover:text-white transition-colors"
                            title="Replace the loaded audio"
                        >
                            <RefreshCw className="w-3 h-3" /> Replace audio
                        </button>
                        <button
                            onClick={handleClear}
                            className="nodrag flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium bg-gray-800 border border-gray-700 text-gray-400 hover:border-red-400 hover:text-red-300 transition-colors"
                            title="Remove the loaded audio"
                        >
                            <Trash2 className="w-3 h-3" /> Clear
                        </button>
                    </div>
                </div>
            )}

            {(status === "empty" || status === "ready") && (
                <div className="flex flex-col gap-1">
                    <span className="text-[9px] text-gray-500 uppercase tracking-wide">Starter sounds</span>
                    <div className="flex flex-wrap gap-1">
                        {STARTER_SOUNDS.map((s) => (
                            <button
                                key={s.id}
                                onClick={() => void handleStarterSound(s.id)}
                                className="text-[10px] px-1.5 py-0.5 rounded bg-gray-800 border border-gray-700 text-gray-300 hover:border-violet-400 hover:text-white"
                                title={`${s.source} (${s.license})`}
                            >
                                {s.name}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a,.aif,.aiff"
                multiple
                className="hidden"
                onChange={(e) => { if (e.target.files) void handleFiles(e.target.files); e.target.value = ""; }}
            />
        </div>
    );

    return (
        <NodeShell id={id} data={data} spec={spec} selected={selected} onParameterChange={onParameterChange}>
            {content}
        </NodeShell>
    );
}
