"use client";
import React from "react";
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
        { key: "loop", kind: "bool", default: false, label: "Loop" },
        { key: "cutoff", kind: "number", default: 20000, min: 20, max: 20000, step: 1, label: "Cutoff", badge: "Hz" },
        { key: "resonance", kind: "number", default: 0, min: 0, max: 1, step: 0.01, label: "Resonance" },
        { key: "gain", kind: "number", default: 0.8, min: 0, max: 2, step: 0.01, label: "Gain" },
    ],
    help: {
        description:
            "Sample playback pitched by MIDI note. Drop one audio file in and it's playable across the whole keyboard, correctly pitched — or drop several note-named files (e.g. \"C4.wav\") for a real multi-sample instrument.",
        inputs: [
            { name: "MIDI In", description: "Incoming MIDI note events." },
            { name: "Attack/Decay/Sustain/Release", description: "Amplitude envelope, applied on top of the recording." },
            { name: "Loop", description: "Repeat the sample for as long as the note is held, instead of playing once." },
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
    loop?: boolean;
    cutoff?: number;
    resonance?: number;
    onParameterChange: (nodeId: string, key: string, value: unknown) => void;
    [k: string]: unknown;
}
interface SamplerNodeProps { id: string; selected?: boolean; data: SamplerNodeData; }

type Status = "empty" | "loading" | "ready" | "error";

// ─── Waveform thumbnail ─────────────────────────────────────────────────────

/** Cheap min/max-per-column peak overview — enough to recognise "yep, that's the kick" at a
 * glance, not a full waveform editor. */
function WaveformThumbnail({ pcm }: { pcm: Float32Array }) {
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const width = 220;
    const height = 36;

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

    return (
        <canvas
            ref={canvasRef}
            width={width}
            height={height}
            className="w-full rounded bg-black/30"
            style={{ height }}
        />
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

    const persistAndSend = React.useCallback(
        (next: ResolvedZone[]) => {
            setZones(next);
            audioManager.loadSamplerZones(
                id,
                next.map((z) => ({
                    pcm: z.pcm, sampleRate: z.sampleRate,
                    rootMidi: z.rootMidi, lowMidi: z.lowMidi, highMidi: z.highMidi,
                })),
            );
            const metadata: ZoneMetadata[] = next.map((z) => ({
                assetId: z.assetId, name: z.name,
                rootMidi: z.rootMidi, lowMidi: z.lowMidi, highMidi: z.highMidi,
            }));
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
                audioManager.loadSamplerZones(
                    id,
                    resolved.map((z) => ({
                        pcm: z.pcm, sampleRate: z.sampleRate,
                        rootMidi: z.rootMidi, lowMidi: z.lowMidi, highMidi: z.highMidi,
                    })),
                );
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
        <div className="flex flex-col gap-2 min-w-[240px]">
            {status === "empty" && (
                <div
                    onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    onClick={() => fileInputRef.current?.click()}
                    className={`flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-3 py-4 text-center cursor-pointer transition-colors ${dragOver ? "border-violet-400 bg-violet-500/10" : "border-gray-600 hover:border-gray-500"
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
                <div className="flex flex-col gap-2">
                    {zones.map((z, i) => (
                        <div key={z.assetId + i} className="flex flex-col gap-1 rounded-lg border border-gray-700 bg-black/20 px-2 py-1.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] text-gray-200 truncate" title={z.name}>{z.name}</span>
                                <input
                                    type="text"
                                    defaultValue={midiToNoteName(z.rootMidi)}
                                    onBlur={(e) => handleRootOverride(i, e.target.value)}
                                    className="w-14 shrink-0 bg-gray-800 border border-gray-600 rounded px-1 py-0.5 text-[10px] text-white text-center"
                                    title="Root note — edit if the auto-detected pitch is wrong"
                                />
                            </div>
                            <WaveformThumbnail pcm={z.pcm} />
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
                            className="text-[10px] text-gray-300 hover:text-white underline"
                        >
                            Replace
                        </button>
                        <button
                            onClick={handleClear}
                            className="text-[10px] text-gray-400 hover:text-red-300 underline"
                        >
                            Clear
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
