"use client";
import React from "react";
import { Search, SquareDashed } from "lucide-react";
import { NODE_CATEGORIES } from "@core-audio/client/nodeRegistry";

interface AddNodeMenuProps {
    /** Viewport (client) coordinates to anchor the menu's top-left near — clamped so the
     * whole menu stays on screen. */
    screenPos: { x: number; y: number };
    /** Restricts the list to these node types (e.g. only ones that could receive a dangling
     * connection). Omit for the unfiltered "add any node" menu. */
    filterTypes?: string[];
    title: string;
    /** An extra, visually distinct entry pinned above the categorized list — e.g. "Group
     * selection" when right-clicking with nodes selected. */
    topAction?: { label: string; onClick: () => void };
    onPick: (type: string) => void;
    onClose: () => void;
}

const MENU_WIDTH = 260;
const MENU_MAX_HEIGHT = 380;

export default function AddNodeMenu({ screenPos, filterTypes, title, topAction, onPick, onClose }: AddNodeMenuProps) {
    const [searchTerm, setSearchTerm] = React.useState("");
    const menuRef = React.useRef<HTMLDivElement | null>(null);
    const searchRef = React.useRef<HTMLInputElement | null>(null);

    React.useEffect(() => {
        searchRef.current?.focus();
    }, []);

    React.useEffect(() => {
        const onDocPointerDown = (e: PointerEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        document.addEventListener("pointerdown", onDocPointerDown, { capture: true });
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onDocPointerDown, { capture: true });
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [onClose]);

    const filterSet = filterTypes ? new Set(filterTypes) : null;
    const categories = NODE_CATEGORIES
        .map((cat) => ({
            ...cat,
            nodes: cat.nodes.filter((d) => {
                if (filterSet && !filterSet.has(d.type)) return false;
                if (searchTerm && !d.name.toLowerCase().includes(searchTerm.toLowerCase())) return false;
                return true;
            }),
        }))
        .filter((cat) => cat.nodes.length > 0);

    const left = Math.min(screenPos.x, window.innerWidth - MENU_WIDTH - 12);
    const top = Math.min(screenPos.y, window.innerHeight - MENU_MAX_HEIGHT - 12);

    return (
        <div
            ref={menuRef}
            role="menu"
            className="fixed z-[100] bg-gray-900/95 backdrop-blur-md border border-gray-700 rounded-lg shadow-xl flex flex-col"
            style={{ left: Math.max(8, left), top: Math.max(8, top), width: MENU_WIDTH, maxHeight: MENU_MAX_HEIGHT }}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
        >
            {topAction && (
                <div className="p-1.5 border-b border-gray-700/80 shrink-0">
                    <button
                        role="menuitem"
                        onClick={topAction.onClick}
                        className="w-full flex items-center gap-2 px-2 py-2 rounded-md text-left bg-violet-500/15 border border-violet-500/40 hover:bg-violet-500/25 transition-colors"
                    >
                        <SquareDashed className="w-4 h-4 shrink-0 text-violet-300" />
                        <span className="text-xs font-medium text-violet-200">{topAction.label}</span>
                    </button>
                </div>
            )}
            <div className="p-2 border-b border-gray-700/80 shrink-0">
                <div className="flex items-center justify-between px-1 pb-1.5">
                    <span className="text-[10px] uppercase tracking-wide text-gray-400">{title}</span>
                </div>
                <div className="relative">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
                    <input
                        ref={searchRef}
                        type="text"
                        placeholder="Search nodes..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full pl-7 pr-2 py-1.5 bg-gray-800 border border-gray-600 rounded-md text-xs text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                    />
                </div>
            </div>
            <div className="overflow-y-auto p-1.5 space-y-2">
                {categories.length === 0 && (
                    <div className="px-2 py-3 text-xs text-gray-500 text-center">
                        {filterSet ? "Nothing compatible found." : "No matching nodes."}
                    </div>
                )}
                {categories.map((cat) => (
                    <div key={cat.name}>
                        <h4 className="text-[10px] font-medium text-gray-500 mb-1 px-1.5 tracking-wide uppercase">{cat.name}</h4>
                        <div className="flex flex-col">
                            {cat.nodes.map((d) => {
                                const Icon = d.icon;
                                return (
                                    <button
                                        key={d.type}
                                        role="menuitem"
                                        onClick={() => onPick(d.type)}
                                        className="flex items-center gap-2 px-1.5 py-1.5 rounded-md text-left hover:bg-gray-800 transition-colors"
                                    >
                                        <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: cat.color }} />
                                        <span className="text-xs text-gray-200 truncate">{d.name}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
