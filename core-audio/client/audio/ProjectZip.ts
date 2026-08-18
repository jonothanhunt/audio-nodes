/**
 * Portable project export/import: `project.json` plus an `assets/` folder containing the
 * actual audio bytes any Sampler node references, bundled as a single `.zip`.
 *
 * This is what makes a project truly move between machines/browsers. The plain `.json`
 * save already round-trips a Sampler node's structure correctly — `data.zones` is just a
 * small array of `{ assetId, rootMidi, ... }` objects, no different from any other node's
 * params — but `assetId` is a reference into this *browser's* local IndexedDB (see
 * AssetStore.ts). Opened on a different machine, or after clearing site data, those
 * references point at nothing. The zip closes that gap by carrying the referenced bytes
 * alongside the same project.json, with no changes to the JSON format itself.
 *
 * Content-addressing does the rest: AssetStore's id is a hash of the bytes, so importing an
 * asset whose exact bytes are already present locally is a no-op dedupe, and — the property
 * this module actually depends on — re-hashing the *same* bytes on import reproduces the
 * *same* id the project.json's zone metadata already references. No id-remapping needed.
 */

import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { getAsset, putAsset } from "@core-audio/client/assets/AssetStore";
import type { ProjectSaveFile } from "@/types/project";

const PROJECT_JSON_PATH = "project.json";
const ASSETS_DIR = "assets/";

const EXTENSION_BY_MIME: Record<string, string> = {
    "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav",
    "audio/mpeg": "mp3", "audio/mp3": "mp3",
    "audio/flac": "flac", "audio/x-flac": "flac",
    "audio/ogg": "ogg", "audio/vorbis": "ogg",
    "audio/mp4": "m4a", "audio/x-m4a": "m4a",
    "audio/aac": "aac",
    "audio/aiff": "aiff", "audio/x-aiff": "aiff",
};
const MIME_BY_EXTENSION: Record<string, string> = Object.fromEntries(
    Object.entries(EXTENSION_BY_MIME).map(([mime, ext]) => [ext, mime]),
);

/** Every distinct assetId referenced by any Sampler node's zones in a project. */
function collectAssetIds(project: ProjectSaveFile): string[] {
    const ids = new Set<string>();
    for (const node of project.nodes) {
        if (node.type !== "sampler") continue;
        const zones = (node.data?.zones as Array<{ assetId?: unknown }> | undefined) ?? [];
        for (const z of zones) {
            if (z && typeof z.assetId === "string") ids.add(z.assetId);
        }
    }
    return Array.from(ids);
}

export interface BuiltProjectZip {
    bytes: Uint8Array;
    /** Referenced assetIds that weren't found locally — the export still succeeds with
     * whatever assets *are* available (a partial export is more useful than none), but the
     * caller should surface this so the user knows those samples won't come along. */
    missingAssetIds: string[];
}

/** Build a portable `.zip`: project.json plus every asset any Sampler node references. */
export async function buildProjectZip(project: ProjectSaveFile): Promise<BuiltProjectZip> {
    const files: Record<string, Uint8Array> = {
        [PROJECT_JSON_PATH]: strToU8(JSON.stringify(project, null, 2)),
    };
    const missingAssetIds: string[] = [];

    for (const id of collectAssetIds(project)) {
        const asset = await getAsset(id);
        if (!asset) {
            missingAssetIds.push(id);
            continue;
        }
        const ext = EXTENSION_BY_MIME[asset.mimeType.toLowerCase()] ?? "bin";
        files[`${ASSETS_DIR}${id}.${ext}`] = new Uint8Array(asset.bytes);
    }

    return { bytes: zipSync(files), missingAssetIds };
}

export interface ImportedProjectZip {
    project: ProjectSaveFile;
    /** assetIds pulled out of the zip and written into the local asset store. */
    importedAssetIds: string[];
}

export class InvalidProjectZipError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InvalidProjectZipError";
    }
}

/** Extract a project + its bundled assets from a `.zip`, restoring assets into the local
 * asset store so the project's existing `assetId` references resolve. */
export async function importProjectZip(bytes: Uint8Array): Promise<ImportedProjectZip> {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes);
    } catch (err) {
        throw new InvalidProjectZipError(`Not a valid zip file: ${err instanceof Error ? err.message : String(err)}`);
    }

    const projectBytes = files[PROJECT_JSON_PATH];
    if (!projectBytes) {
        throw new InvalidProjectZipError(`Zip does not contain ${PROJECT_JSON_PATH}`);
    }

    let project: ProjectSaveFile;
    try {
        project = JSON.parse(strFromU8(projectBytes)) as ProjectSaveFile;
    } catch (err) {
        throw new InvalidProjectZipError(`${PROJECT_JSON_PATH} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }

    const importedAssetIds: string[] = [];
    for (const [path, data] of Object.entries(files)) {
        if (path === PROJECT_JSON_PATH || !path.startsWith(ASSETS_DIR)) continue;
        const filename = path.slice(ASSETS_DIR.length);
        const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase() : "";
        const mimeType = MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
        // Slice out exactly this entry's bytes — unzipSync's arrays are views that may share
        // an underlying buffer with other entries, so `data.buffer` alone isn't safe to hand
        // to putAsset (it would include neighbouring files' bytes in the hash/storage).
        // fflate's output is always backed by a plain ArrayBuffer, never SharedArrayBuffer —
        // the union in .buffer's type is TS being generically correct about TypedArrays.
        const bytesCopy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
        const id = await putAsset(bytesCopy, filename, mimeType);
        importedAssetIds.push(id);
    }

    return { project, importedAssetIds };
}
