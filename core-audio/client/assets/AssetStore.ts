/**
 * Local-first storage for sampler audio assets (uploaded files, fetched starter sounds).
 *
 * IndexedDB rather than localStorage because sample audio is easily multi-megabyte and
 * localStorage's synchronous, ~5MB-total API is the wrong tool for that. Content-addressed
 * (the id is a hash of the bytes) so the same file uploaded twice — or reappearing via a
 * `.zip` import on a browser that already has it — naturally dedupes instead of piling up
 * copies. No external dependency: this is a thin wrapper over the browser's own IndexedDB,
 * in keeping with how the rest of this codebase hand-rolls small self-contained utilities
 * (see WavEncoder.ts) rather than reaching for a library.
 */

const DB_NAME = "audio-nodes-assets";
const DB_VERSION = 1;
const STORE_NAME = "assets";

export interface StoredAsset {
    /** SHA-256 hex digest of `bytes` — also the primary key. */
    id: string;
    /** Original filename, for display only. */
    name: string;
    mimeType: string;
    bytes: ArrayBuffer;
    createdAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: "id" });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return dbPromise;
}

/** Content hash used as the asset id. Exported for the zip-import path, which needs to
 * name files by hash without necessarily going through putAsset first. */
export async function hashBytes(bytes: ArrayBuffer): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

/**
 * Store an asset, returning its content-hash id. Safe to call repeatedly with the same
 * bytes — `put` on a hash-keyed store is idempotent, so re-uploading (or re-importing via
 * zip) the same file is a cheap no-op rather than a duplicate.
 */
export async function putAsset(
    bytes: ArrayBuffer,
    name: string,
    mimeType: string,
): Promise<string> {
    const id = await hashBytes(bytes);
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const asset: StoredAsset = { id, name, mimeType, bytes, createdAt: Date.now() };
        tx.objectStore(STORE_NAME).put(asset);
        tx.oncomplete = () => resolve(id);
        tx.onerror = () => reject(tx.error);
    });
}

export async function getAsset(id: string): Promise<StoredAsset | null> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve((req.result as StoredAsset | undefined) ?? null);
        req.onerror = () => reject(req.error);
    });
}

export async function hasAsset(id: string): Promise<boolean> {
    return (await getAsset(id)) !== null;
}

export async function deleteAsset(id: string): Promise<void> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

/** Every stored asset. Used by `.zip` export to walk the assets a project references. */
export async function getAllAssets(): Promise<StoredAsset[]> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as StoredAsset[]) ?? []);
        req.onerror = () => reject(req.error);
    });
}
