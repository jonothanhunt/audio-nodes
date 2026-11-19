"use client";

import React from "react";
import { Download, Upload, RotateCcw } from "lucide-react";

interface Props {
    onSaveZip: () => void | Promise<void>;
    onLoadObject: (obj: unknown) => void;
    onLoadZipFile: (file: File) => void | Promise<void>;
    onLoadDefault: () => void | Promise<boolean>;
}

export default function SaveLoadPanel({
    onSaveZip,
    onLoadObject,
    onLoadZipFile,
    onLoadDefault,
}: Props) {
    const fileInputRef = React.useRef<HTMLInputElement | null>(null);

    const handleLoadFile = React.useCallback(
        (file: File) => {
            if (file.name.endsWith(".zip") || file.type === "application/zip" || file.type === "application/x-zip-compressed") {
                void onLoadZipFile(file);
                return;
            }
            // .json is still accepted on load (e.g. a project saved before .zip export
            // existed) even though it's no longer offered as a save format.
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

    return (
        <div data-save-load-panel className="bg-gray-800/80 backdrop-blur-md rounded-xl p-3 shadow border border-gray-700/80">
            <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json,application/zip,.zip"
                className="hidden"
                onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleLoadFile(f);
                    // reset the input so picking the same file again works
                    if (fileInputRef.current) fileInputRef.current.value = "";
                }}
            />
            <div className="grid grid-cols-3 gap-2">
                <button
                    onClick={() => void onSaveZip()}
                    className="flex flex-col items-center gap-1 px-2 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white text-xs transition-colors"
                    title="Save this project as a portable .zip (includes any Sampler audio)"
                >
                    <Download className="w-4 h-4" />
                    Save
                </button>
                <button
                    onClick={() => fileInputRef.current?.click()}
                    className="flex flex-col items-center gap-1 px-2 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white text-xs transition-colors"
                    title="Load a project from a .zip (or an older .json) file"
                >
                    <Upload className="w-4 h-4" />
                    Load
                </button>
                <button
                    onClick={() => void onLoadDefault()}
                    className="flex flex-col items-center gap-1 px-2 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white text-xs transition-colors"
                    title="Reset to the starter project"
                >
                    <RotateCcw className="w-4 h-4" />
                    Reset
                </button>
            </div>
        </div>
    );
}
