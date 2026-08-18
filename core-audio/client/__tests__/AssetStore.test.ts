import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { putAsset, getAsset, hasAsset, deleteAsset, getAllAssets, hashBytes } from '../assets/AssetStore';

describe('AssetStore', () => {
    it('stores and retrieves an asset by its returned id', async () => {
        const bytes = new Uint8Array([10, 20, 30]).buffer;
        const id = await putAsset(bytes, 'clap.wav', 'audio/wav');

        const asset = await getAsset(id);
        expect(asset).not.toBeNull();
        expect(asset!.name).toBe('clap.wav');
        expect(asset!.mimeType).toBe('audio/wav');
        expect(Array.from(new Uint8Array(asset!.bytes))).toEqual([10, 20, 30]);
    });

    it('is content-addressed: the id is a hash of the bytes', async () => {
        const bytes = new Uint8Array([1, 2, 3]).buffer;
        const id = await putAsset(bytes, 'a.wav', 'audio/wav');
        expect(id).toBe(await hashBytes(bytes));
    });

    it('dedupes identical bytes to the same id, keeping one entry', async () => {
        const bytes1 = new Uint8Array([5, 5, 5]).buffer;
        const bytes2 = new Uint8Array([5, 5, 5]).buffer; // same content, different buffer
        const id1 = await putAsset(bytes1, 'first-name.wav', 'audio/wav');
        const id2 = await putAsset(bytes2, 'second-name.wav', 'audio/wav');
        expect(id1).toBe(id2);
    });

    it('gives different content different ids', async () => {
        const idA = await putAsset(new Uint8Array([1]).buffer, 'a.wav', 'audio/wav');
        const idB = await putAsset(new Uint8Array([2]).buffer, 'b.wav', 'audio/wav');
        expect(idA).not.toBe(idB);
    });

    it('returns null for an id that was never stored', async () => {
        expect(await getAsset('0'.repeat(64))).toBeNull();
        expect(await hasAsset('0'.repeat(64))).toBe(false);
    });

    it('reports hasAsset correctly once stored', async () => {
        const id = await putAsset(new Uint8Array([7]).buffer, 'x.wav', 'audio/wav');
        expect(await hasAsset(id)).toBe(true);
    });

    it('deletes an asset', async () => {
        const id = await putAsset(new Uint8Array([8]).buffer, 'y.wav', 'audio/wav');
        expect(await hasAsset(id)).toBe(true);
        await deleteAsset(id);
        expect(await hasAsset(id)).toBe(false);
    });

    it('lists every stored asset via getAllAssets', async () => {
        const before = await getAllAssets();
        const beforeCount = before.length;
        await putAsset(new Uint8Array([100]).buffer, 'p.wav', 'audio/wav');
        await putAsset(new Uint8Array([101]).buffer, 'q.wav', 'audio/wav');
        const after = await getAllAssets();
        expect(after.length).toBe(beforeCount + 2);
    });
});
