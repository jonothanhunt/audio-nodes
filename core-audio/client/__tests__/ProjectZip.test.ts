import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { buildProjectZip, importProjectZip, InvalidProjectZipError } from '../audio/ProjectZip';
import { putAsset, getAsset } from '../assets/AssetStore';
import type { ProjectSaveFile } from '@/types/project';

function projectWithSampler(zones: Array<{ assetId: string; name: string; rootMidi: number; lowMidi: number; highMidi: number }>): ProjectSaveFile {
    return {
        version: 1,
        nodes: [
            {
                id: 'n1', type: 'sampler', position: { x: 0, y: 0 },
                data: { zones, gain: 0.8 },
            },
            {
                id: 'n2', type: 'oscillator', position: { x: 100, y: 0 },
                data: { frequency: 440 }, // no assetId reference — must not confuse asset collection
            },
        ],
        edges: [],
    };
}

describe('buildProjectZip / importProjectZip round trip', () => {
    it('bundles a referenced asset and restores it with a matching id on import', async () => {
        const bytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
        const assetId = await putAsset(bytes, 'kick.wav', 'audio/wav');
        const project = projectWithSampler([
            { assetId, name: 'kick.wav', rootMidi: 60, lowMidi: 0, highMidi: 127 },
        ]);

        const built = await buildProjectZip(project);
        expect(built.missingAssetIds).toEqual([]);
        expect(built.bytes.length).toBeGreaterThan(0);

        const imported = await importProjectZip(built.bytes);
        expect(imported.project.nodes).toHaveLength(2);
        expect(imported.importedAssetIds).toEqual([assetId]);

        // The whole point: re-importing reproduces the SAME id (content-hash addressed),
        // so the imported project's zone metadata (unchanged, still referencing `assetId`)
        // resolves against the freshly-restored asset with no remapping.
        const restored = await getAsset(assetId);
        expect(restored).not.toBeNull();
        expect(Array.from(new Uint8Array(restored!.bytes))).toEqual([1, 2, 3, 4, 5]);
    });

    it('dedupes assets shared by multiple sampler nodes into one zip entry', async () => {
        const bytes = new Uint8Array([9, 9, 9]).buffer;
        const assetId = await putAsset(bytes, 'shared.wav', 'audio/wav');
        const project: ProjectSaveFile = {
            version: 1,
            nodes: [
                { id: 'a', type: 'sampler', position: { x: 0, y: 0 }, data: { zones: [{ assetId, name: 'shared.wav', rootMidi: 60, lowMidi: 0, highMidi: 63 }] } },
                { id: 'b', type: 'sampler', position: { x: 0, y: 0 }, data: { zones: [{ assetId, name: 'shared.wav', rootMidi: 60, lowMidi: 64, highMidi: 127 }] } },
            ],
            edges: [],
        };

        const built = await buildProjectZip(project);
        const imported = await importProjectZip(built.bytes);
        expect(imported.importedAssetIds).toEqual([assetId]); // one entry, not two
    });

    it('reports missing assets rather than failing the whole export', async () => {
        const project = projectWithSampler([
            { assetId: 'not-in-the-store', name: 'ghost.wav', rootMidi: 60, lowMidi: 0, highMidi: 127 },
        ]);

        const built = await buildProjectZip(project);
        expect(built.missingAssetIds).toEqual(['not-in-the-store']);
        // The zip is still valid and importable — just without that one asset.
        const imported = await importProjectZip(built.bytes);
        expect(imported.project.nodes).toHaveLength(2);
        expect(imported.importedAssetIds).toEqual([]);
    });

    it('produces a project.json a plain-JSON project (no samplers) still round-trips through', async () => {
        const project: ProjectSaveFile = {
            version: 1,
            nodes: [{ id: 'a', type: 'oscillator', position: { x: 0, y: 0 }, data: { frequency: 220 } }],
            edges: [],
        };
        const built = await buildProjectZip(project);
        expect(built.missingAssetIds).toEqual([]);
        const imported = await importProjectZip(built.bytes);
        expect(imported.project).toEqual(project);
        expect(imported.importedAssetIds).toEqual([]);
    });

    it('rejects a zip with no project.json', async () => {
        const { zipSync, strToU8 } = await import('fflate');
        const fakeZip = zipSync({ 'readme.txt': strToU8('not a project') });
        await expect(importProjectZip(fakeZip)).rejects.toThrow(InvalidProjectZipError);
    });

    it('rejects bytes that are not a zip at all', async () => {
        await expect(importProjectZip(new Uint8Array([1, 2, 3]))).rejects.toThrow(InvalidProjectZipError);
    });

    it('rejects a project.json entry that is not valid JSON', async () => {
        const { zipSync, strToU8 } = await import('fflate');
        const fakeZip = zipSync({ 'project.json': strToU8('{not valid json') });
        await expect(importProjectZip(fakeZip)).rejects.toThrow(InvalidProjectZipError);
    });

    it('does not let one asset entry leak bytes into another (unzipSync view slicing)', async () => {
        // Two different-content assets, deliberately of different lengths, to catch a bug
        // where a shared underlying buffer view isn't sliced correctly on import.
        const idA = await putAsset(new Uint8Array([1, 1, 1]).buffer, 'a.wav', 'audio/wav');
        const idB = await putAsset(new Uint8Array([2, 2, 2, 2, 2]).buffer, 'b.wav', 'audio/wav');
        const project = projectWithSampler([
            { assetId: idA, name: 'a.wav', rootMidi: 60, lowMidi: 0, highMidi: 63 },
            { assetId: idB, name: 'b.wav', rootMidi: 64, lowMidi: 64, highMidi: 127 },
        ]);

        const built = await buildProjectZip(project);
        await importProjectZip(built.bytes);

        const restoredA = await getAsset(idA);
        const restoredB = await getAsset(idB);
        expect(Array.from(new Uint8Array(restoredA!.bytes))).toEqual([1, 1, 1]);
        expect(Array.from(new Uint8Array(restoredB!.bytes))).toEqual([2, 2, 2, 2, 2]);
    });
});
