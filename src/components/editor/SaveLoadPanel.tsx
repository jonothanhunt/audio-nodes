"use client";

import React from "react";

interface Props {
    onSave: () => void;
    onSaveZip: () => void | Promise<void>;
    onLoadObject: (obj: unknown) => void;
    onLoadZipFile: (file: File) => void | Promise<void>;
    onLoadDefault: () => void | Promise<boolean>;
}

export default function SaveLoadPanel({
    onSave,
    onSaveZip,
    onLoadObject,
    onLoadZipFile,
    onLoadDefault,
}: Props) {
    const fileInputRef = React.useRef<HTMLInputElement | null>(null);
    const saveMenuRef = React.useRef<HTMLDivElement | null>(null);
    const loadMenuRef = React.useRef<HTMLDivElement | null>(null);
    const [openMenu, setOpenMenu] = React.useState<"save" | "load" | null>(null);

    const handleLoadFile = React.useCallback(
        (file: File) => {
            if (file.name.endsWith(".zip") || file.type === "application/zip" || file.type === "application/x-zip-compressed") {
                void onLoadZipFile(file);
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const obj = JSON.parse(
                        String(reader.result || "{}"),
                    ) as unknown;
                    onLoadObject(obj);
                } catch (err) {
                    console.error("Failed to parse project file:", err);
                }
            };
            reader.readAsText(file);
        },
        [onLoadObject, onLoadZipFile],
    );

    const onPickLoadFile = React.useCallback(() => {
        fileInputRef.current?.click();
    }, []);

    // Close whichever menu is open on an outside click / Escape
    React.useEffect(() => {
        const onDocMouseDown = (e: MouseEvent) => {
            if (!openMenu) return;
            const target = e.target as Node | null;
            const activeRef = openMenu === "save" ? saveMenuRef : loadMenuRef;
            if (activeRef.current && target && !activeRef.current.contains(target)) {
                setOpenMenu(null);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") setOpenMenu(null);
        };
        document.addEventListener("mousedown", onDocMouseDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("mousedown", onDocMouseDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [openMenu]);

    return (
        <div data-save-load-panel className="relative z-40 bg-gray-800/80 backdrop-blur-md rounded-xl p-3 shadow border border-gray-700/80">
            <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json,application/zip,.zip"
                className="hidden"
                onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleLoadFile(f);
                    setOpenMenu(null);
                    // reset the input so picking the same file again works
                    if (fileInputRef.current) fileInputRef.current.value = "";
                }}
            />
            <div className="grid grid-cols-2 gap-2">
                {/* Save dropdown */}
                <div className="relative" ref={saveMenuRef}>
                    <button
                        onClick={() => setOpenMenu((m) => (m === "save" ? null : "save"))}
                        className="px-3 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white text-sm w-full flex items-center justify-center gap-1"
                        title="Save options"
                        aria-haspopup="menu"
                        aria-expanded={openMenu === "save"}
                    >
                        Save
                        <span className="text-gray-300">▾</span>
                    </button>
                    {openMenu === "save" && (
                        <div
                            role="menu"
                            className="absolute left-0 mt-2 w-56 rounded-md border border-gray-700/80 bg-gray-800/95 backdrop-blur-md shadow-lg z-50 overflow-hidden"
                        >
                            <button
                                role="menuitem"
                                onClick={() => { onSave(); setOpenMenu(null); }}
                                className="block w-full text-left px-3 py-2 text-sm text-white hover:bg-gray-700/80"
                                title="Project structure only — Sampler audio won't travel with it unless this browser already has it"
                            >
                                Save as .json
                            </button>
                            <button
                                role="menuitem"
                                onClick={() => { void onSaveZip(); setOpenMenu(null); }}
                                className="block w-full text-left px-3 py-2 text-sm text-white hover:bg-gray-700/80"
                                title="Self-contained: includes every Sampler node's audio, portable to another browser/machine"
                            >
                                Save as .zip
                                <span className="block text-[10px] text-gray-400 leading-tight">Includes sample audio</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* Load dropdown */}
                <div className="relative" ref={loadMenuRef}>
                    <button
                        onClick={() => setOpenMenu((m) => (m === "load" ? null : "load"))}
                        className="px-3 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white text-sm w-full flex items-center justify-center gap-1"
                        title="Load options"
                        aria-haspopup="menu"
                        aria-expanded={openMenu === "load"}
                    >
                        Load
                        <span className="text-gray-300">▾</span>
                    </button>
                    {openMenu === "load" && (
                        <div
                            role="menu"
                            className="absolute right-0 mt-2 w-44 rounded-md border border-gray-700/80 bg-gray-800/95 backdrop-blur-md shadow-lg z-50 overflow-hidden"
                        >
                            <button
                                role="menuitem"
                                onClick={() => {
                                    void onLoadDefault();
                                    setOpenMenu(null);
                                }}
                                className="block w-full text-left px-3 py-2 text-sm text-white hover:bg-gray-700/80"
                            >
                                Load Default
                            </button>
                            <button
                                role="menuitem"
                                onClick={() => {
                                    onPickLoadFile();
                                }}
                                className="block w-full text-left px-3 py-2 text-sm text-white hover:bg-gray-700/80"
                                title="Accepts .json or .zip"
                            >
                                Load File…
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
