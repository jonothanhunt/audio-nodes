/**
 * Turns one or more uploaded audio files into Sampler zones: decoded mono PCM, a root note,
 * and (for multi-file drops) a key range. This is the piece that makes the Sampler feel like
 * GarageBand's Quick Sampler — drop a file, it's already playable — while also handling the
 * "drop a folder of note-named samples" case without a full SFZ parser (see docs/PLAN.md,
 * "Sampler + portable assets" for why filename-convention parsing was chosen over that).
 */

import { getAsset, putAsset } from "@core-audio/client/assets/AssetStore";
import { detectPitch } from "./PitchDetector";
import { parseNoteNameFromFilename } from "./NoteNames";

export interface ResolvedZone {
    assetId: string;
    name: string;
    pcm: Float32Array;
    sampleRate: number;
    rootMidi: number;
    lowMidi: number;
    highMidi: number;
    /** How the root note was determined — surfaced so the UI can show e.g. "detected" vs
     * "from filename" vs "default", and let the user know a guess might need correcting. */
    rootSource: "filename" | "detected" | "default";
    /** Crop region within `pcm`, as fractions (0..1) — the waveform editor's drag handles.
     * Defaults to the whole sample. */
    startFrac: number;
    endFrac: number;
    /** Repeat the cropped region for as long as the note is held, instead of playing once. */
    loop: boolean;
}

const DEFAULT_ROOT_MIDI = 60; // C4 — used when neither the filename nor pitch detection yields a note

async function decodeToMonoPcm(bytes: ArrayBuffer): Promise<{ pcm: Float32Array; sampleRate: number }> {
    const AudioContextClass =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioContextClass();
    try {
        // decodeAudioData detaches/consumes its input, so hand it a copy — the original
        // bytes are still needed afterwards to persist into the asset store.
        const audioBuffer = await ctx.decodeAudioData(bytes.slice(0));
        return { pcm: mixToMono(audioBuffer), sampleRate: audioBuffer.sampleRate };
    } finally {
        // Nothing else uses this context; free it rather than leaving it running.
        void ctx.close().catch(() => { });
    }
}

function mixToMono(buffer: AudioBuffer): Float32Array {
    if (buffer.numberOfChannels <= 1) return buffer.getChannelData(0).slice();
    const len = buffer.length;
    const out = new Float32Array(len);
    const inv = 1 / buffer.numberOfChannels;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch);
        for (let i = 0; i < len; i++) out[i] += data[i] * inv;
    }
    return out;
}

interface DecodedFile {
    assetId: string;
    name: string;
    pcm: Float32Array;
    sampleRate: number;
    root: number;
    rootSource: ResolvedZone["rootSource"];
}

async function decodeFile(file: File): Promise<DecodedFile> {
    const bytes = await file.arrayBuffer();
    const [assetId, { pcm, sampleRate }] = await Promise.all([
        putAsset(bytes.slice(0), file.name, file.type || "application/octet-stream"),
        decodeToMonoPcm(bytes),
    ]);

    const fromFilename = parseNoteNameFromFilename(file.name);
    if (fromFilename !== null) {
        return { assetId, name: file.name, pcm, sampleRate, root: fromFilename, rootSource: "filename" };
    }

    const estimate = detectPitch(pcm, sampleRate);
    if (estimate !== null) {
        return { assetId, name: file.name, pcm, sampleRate, root: estimate.midiNote, rootSource: "detected" };
    }

    return { assetId, name: file.name, pcm, sampleRate, root: DEFAULT_ROOT_MIDI, rootSource: "default" };
}

/**
 * Fetch a single audio file from a URL and build a full-range zone from it — used for the
 * curated starter sounds, where the root note is already known (it's part of the curated
 * list) rather than something to detect.
 */
export async function buildZoneFromUrl(
    url: string,
    name: string,
    rootMidi: number,
): Promise<ResolvedZone> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${name}: ${res.status} ${res.statusText}`);
    const bytes = await res.arrayBuffer();
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    const [assetId, { pcm, sampleRate }] = await Promise.all([
        putAsset(bytes.slice(0), name, contentType),
        decodeToMonoPcm(bytes),
    ]);
    return {
        assetId, name, pcm, sampleRate,
        rootMidi, lowMidi: 0, highMidi: 127, rootSource: "filename",
        startFrac: 0, endFrac: 1, loop: false,
    };
}

export interface ZoneMetadata {
    assetId: string;
    name: string;
    rootMidi: number;
    lowMidi: number;
    highMidi: number;
    /** Crop region within the asset's decoded PCM, as fractions (0..1). Optional for
     * backward compatibility with metadata saved before crop support existed — absent means
     * "the whole sample" (see the defaulting in rehydrateZones/persistAndSend callers). */
    startFrac?: number;
    endFrac?: number;
    loop?: boolean;
}

/**
 * Rebuild playable zones (decoded PCM) from persisted metadata — the shape saved in a
 * Sampler node's data. Needed because the worklet's audio state is ephemeral: a page
 * reload, or opening a saved project, leaves the WASM SamplerNode with no zones loaded even
 * though the *reference* to them (the assetId) survived. Throws `AssetMissingError` for any
 * zone whose asset isn't in the local store — a real possibility for a project opened on a
 * different browser without its `.zip`'s assets imported — so the UI can surface that
 * distinctly from a generic decode failure.
 */
export async function rehydrateZones(metadata: ZoneMetadata[]): Promise<ResolvedZone[]> {
    return Promise.all(
        metadata.map(async (m) => {
            const asset = await getAsset(m.assetId);
            if (!asset) {
                throw new AssetMissingError(m.assetId, m.name);
            }
            const { pcm, sampleRate } = await decodeToMonoPcm(asset.bytes.slice(0));
            return {
                assetId: m.assetId, name: m.name, pcm, sampleRate,
                rootMidi: m.rootMidi, lowMidi: m.lowMidi, highMidi: m.highMidi,
                rootSource: "filename" as const, // already-resolved metadata, not a fresh guess
                startFrac: typeof m.startFrac === "number" ? m.startFrac : 0,
                endFrac: typeof m.endFrac === "number" ? m.endFrac : 1,
                loop: m.loop ?? false,
            };
        }),
    );
}

export class AssetMissingError extends Error {
    constructor(public readonly assetId: string, public readonly assetName: string) {
        // Parameter named `assetName`, not `name` — Error already has a `name` property
        // (conventionally the class name, set below), and the constructor-parameter
        // shorthand would otherwise silently shadow it with the asset's filename instead.
        super(`Asset "${assetName}" (${assetId}) is not in the local store.`);
        this.name = "AssetMissingError";
    }
}

/**
 * Build zones from a set of dropped/selected files.
 *
 * A single file becomes one zone spanning the whole keyboard (0-127) — the GarageBand
 * Quick-Sampler-style "just works" path, per the user's explicit steer. Multiple files are
 * treated as a multi-sample instrument: each gets its own root, sorted and partitioned by
 * nearest-neighbour key range (the same default behaviour SFZ players fall back to when
 * lokey/hikey aren't hand-specified) — the note-name-in-filename convention verified against
 * real CC0 instrument sets (see docs/PLAN.md) covers this without needing SFZ opcode parsing.
 */
export async function buildZonesFromFiles(files: File[]): Promise<ResolvedZone[]> {
    if (files.length === 0) return [];

    if (files.length === 1) {
        const d = await decodeFile(files[0]);
        return [{
            assetId: d.assetId, name: d.name, pcm: d.pcm, sampleRate: d.sampleRate,
            rootMidi: d.root, lowMidi: 0, highMidi: 127, rootSource: d.rootSource,
            startFrac: 0, endFrac: 1, loop: false,
        }];
    }

    const decoded = await Promise.all(files.map(decodeFile));
    decoded.sort((a, b) => a.root - b.root);

    return decoded.map((d, i) => {
        const prev = i > 0 ? decoded[i - 1] : null;
        const next = i < decoded.length - 1 ? decoded[i + 1] : null;
        // The midpoint note between two neighbouring roots belongs to the lower zone (floor,
        // consistently) — that keeps the ranges adjacent with no gap and no overlap.
        const lowMidi = prev ? Math.floor((prev.root + d.root) / 2) + 1 : 0;
        const highMidi = next ? Math.floor((d.root + next.root) / 2) : 127;
        return {
            assetId: d.assetId, name: d.name, pcm: d.pcm, sampleRate: d.sampleRate,
            rootMidi: d.root, lowMidi, highMidi, rootSource: d.rootSource,
            startFrac: 0, endFrac: 1, loop: false,
        };
    });
}
