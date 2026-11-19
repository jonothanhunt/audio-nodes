import React from "react";

export const NOTE_NAMES = [
    "C",
    "C#",
    "D",
    "D#",
    "E",
    "F",
    "F#",
    "G",
    "G#",
    "A",
    "A#",
    "B",
] as const;

const CELL_PX = 16;
const GAP_PX = 4;

export interface SequencerGridProps {
    noteCount: number;
    bottomMidi: number;
    lengthClamped: number;
    playingProp: boolean;
    currentStep: number;
    /** `steps[col][row]`: `0` = empty, `N` = a note starts here and lasts `N` columns. */
    steps: number[][];
    /** Click an empty cell to add a one-step note; click an occupied cell (a note's start or
     * its sustained tail) to delete that note. */
    toggleStep: (stepIdx: number, noteIdx: number) => void;
    /** Commit a drag-resize of the note starting at (startCol, noteIdx) to a new length. */
    onResizeNote: (startCol: number, noteIdx: number, newLength: number) => void;
    onClearGrid: () => void;
}

interface NoteBar {
    startCol: number;
    noteIdx: number;
    length: number;
}

/** Every note-start cell in the grid, as `{startCol, noteIdx, length}` — one per rendered
 * piano-roll bar. */
function collectNotes(steps: number[][], lengthClamped: number, noteCount: number): NoteBar[] {
    const notes: NoteBar[] = [];
    for (let c = 0; c < lengthClamped; c++) {
        const col = steps[c];
        if (!col) continue;
        for (let r = 0; r < noteCount; r++) {
            const len = col[r] || 0;
            if (len > 0) notes.push({ startCol: c, noteIdx: r, length: len });
        }
    }
    return notes;
}

export function SequencerGrid({
    noteCount,
    bottomMidi,
    lengthClamped,
    playingProp,
    currentStep,
    steps,
    toggleStep,
    onResizeNote,
    onClearGrid,
}: SequencerGridProps) {
    const gridRef = React.useRef<HTMLDivElement | null>(null);

    // While dragging a note's resize handle, its bar renders at `liveLength` instead of the
    // stored value — committed via onResizeNote only on release, matching the Sampler's
    // waveform-crop-editor pattern (scrub live, commit once, don't spam the parent per pixel).
    const [drag, setDrag] = React.useState<{ startCol: number; noteIdx: number; liveLength: number; maxLen: number } | null>(null);
    const dragRef = React.useRef(drag);
    React.useEffect(() => { dragRef.current = drag; }, [drag]);

    // A resize handle sits right on top of part of the note it belongs to (there's nowhere
    // else to put it), so a plain click there — no movement, just press and release — should
    // still fall through to the note's own "click to delete" behaviour. Only suppress that
    // click when the pointer actually moved, i.e. a real resize just happened.
    const didResizeRef = React.useRef(false);

    const notes = React.useMemo(() => collectNotes(steps, lengthClamped, noteCount), [steps, lengthClamped, noteCount]);

    const colFromClientX = React.useCallback((clientX: number) => {
        const rect = gridRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0) return 0;
        const pitch = rect.width / lengthClamped;
        return Math.round((clientX - rect.left) / pitch);
    }, [lengthClamped]);

    const beginResize = React.useCallback(
        (note: NoteBar) => (e: React.PointerEvent) => {
            e.preventDefault();
            e.stopPropagation();
            // Clamp against whichever comes first: the grid's own width, or the next note
            // already placed on this row — notes never overlap.
            let maxLen = lengthClamped - note.startCol;
            for (let c = note.startCol + 1; c < lengthClamped; c++) {
                if ((steps[c]?.[note.noteIdx] || 0) > 0) { maxLen = c - note.startCol; break; }
            }
            didResizeRef.current = false;
            setDrag({ startCol: note.startCol, noteIdx: note.noteIdx, liveLength: note.length, maxLen });
            (e.target as Element).setPointerCapture(e.pointerId);
        },
        [lengthClamped, steps],
    );

    const onResizePointerMove = React.useCallback(
        (e: React.PointerEvent) => {
            if (!drag) return;
            const targetCol = colFromClientX(e.clientX);
            const newLength = Math.max(1, Math.min(targetCol - drag.startCol, drag.maxLen));
            if (newLength !== drag.liveLength) didResizeRef.current = true;
            setDrag((d) => (d ? { ...d, liveLength: newLength } : d));
        },
        [drag, colFromClientX],
    );

    const endResize = React.useCallback(
        (e: React.PointerEvent) => {
            const d = dragRef.current;
            if (!d) return;
            try { (e.target as Element).releasePointerCapture(e.pointerId); } catch { }
            setDrag(null);
            if (didResizeRef.current) onResizeNote(d.startCol, d.noteIdx, d.liveLength);
        },
        [onResizeNote],
    );

    // A real resize also fires a trailing `click` on release — swallow just that one so it
    // doesn't also delete the note it just resized. A click with no drag falls through
    // untouched, so tapping the handle without moving it still deletes as expected.
    const onBarClick = React.useCallback(
        (note: NoteBar) => (e: React.MouseEvent) => {
            e.stopPropagation();
            if (didResizeRef.current) { didResizeRef.current = false; return; }
            toggleStep(note.startCol, note.noteIdx);
        },
        [toggleStep],
    );

    return (
        <div className="mt-6">
            <div className="flex">
                {/* Labels column (note names) */}
                <div className="flex flex-col-reverse gap-1 mr-1">
                    {Array.from({ length: noteCount }).map((_, noteIdx) => {
                        const rowMidi = bottomMidi + noteIdx;
                        const label = NOTE_NAMES[rowMidi % 12];
                        const isC = rowMidi % 12 === 0;
                        return (
                            <div
                                key={noteIdx}
                                className="h-4 w-4 flex items-center justify-end"
                            >
                                <span
                                    className={`text-[10px] ${isC
                                            ? "font-semibold text-gray-200"
                                            : "text-gray-400"
                                        }`}
                                >
                                    {label}
                                </span>
                            </div>
                        );
                    })}
                </div>

                {/* Piano-roll grid: a CSS grid so a note can span multiple columns as one bar */}
                <div
                    ref={gridRef}
                    className="nodrag nowheel relative touch-none"
                    style={{
                        display: "grid",
                        gridTemplateColumns: `repeat(${lengthClamped}, ${CELL_PX}px)`,
                        gridTemplateRows: `repeat(${noteCount}, ${CELL_PX}px)`,
                        gap: `${GAP_PX}px`,
                    }}
                    onPointerMove={onResizePointerMove}
                >
                    {/* Background cells: click an empty one to add a note; click a covered one
                        (hidden under its note's bar) never fires since the bar sits on top. */}
                    {Array.from({ length: lengthClamped }).map((_, stepIdx) =>
                        Array.from({ length: noteCount }).map((_, noteIdx) => {
                            const showPlayhead = playingProp && currentStep >= 0 && stepIdx === currentStep;
                            const rowMidi = bottomMidi + noteIdx;
                            const isSharp = NOTE_NAMES[rowMidi % 12].includes("#");
                            const baseIdle = isSharp ? "bg-gray-800 hover:bg-gray-700" : "bg-gray-700 hover:bg-gray-600";
                            const baseRing = isSharp ? "bg-gray-800" : "bg-gray-700";
                            return (
                                <button
                                    key={`${stepIdx}-${noteIdx}`}
                                    onClick={(e) => { e.stopPropagation(); toggleStep(stepIdx, noteIdx); }}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    className={`w-4 h-4 rounded transition-colors ${showPlayhead ? `${baseRing} ring-1 ring-amber-300/60` : baseIdle}`}
                                    style={{ gridColumn: stepIdx + 1, gridRow: noteCount - noteIdx }}
                                    aria-label={`Step ${stepIdx + 1}, note index ${noteIdx + 1}`}
                                />
                            );
                        }),
                    )}

                    {/* Note bars, on top of the background cells */}
                    {notes.map((note) => {
                        const isDragging = drag && drag.startCol === note.startCol && drag.noteIdx === note.noteIdx;
                        const length = isDragging ? drag.liveLength : note.length;
                        const showPlayhead = playingProp && currentStep >= note.startCol && currentStep < note.startCol + length;
                        return (
                            <button
                                key={`${note.startCol}-${note.noteIdx}`}
                                onClick={onBarClick(note)}
                                onPointerDown={(e) => e.stopPropagation()}
                                className={`relative rounded transition-colors bg-amber-400 hover:bg-amber-300 ${showPlayhead ? "shadow-[0_0_10px_rgba(251,191,36,0.9)]" : "shadow-[0_0_8px_rgba(251,191,36,0.7)]"}`}
                                style={{
                                    gridColumn: `${note.startCol + 1} / ${note.startCol + 1 + length}`,
                                    gridRow: noteCount - note.noteIdx,
                                }}
                                title="Click to remove — drag the right edge to resize"
                                aria-label={`Note at step ${note.startCol + 1}, note index ${note.noteIdx + 1}, length ${length}`}
                            >
                                {/* Resize handle: right-edge strip, drag to lengthen/shorten. A
                                    plain click here (no movement) still bubbles up to the
                                    button's own onClick and deletes the note as normal — only
                                    a real drag is handled specially (see didResizeRef). */}
                                <span
                                    className="nodrag absolute inset-y-0 right-0 w-2 cursor-ew-resize"
                                    onPointerDown={beginResize(note)}
                                    onPointerUp={endResize}
                                />
                            </button>
                        );
                    })}
                </div>
            </div>
            <div className="mt-3 flex justify-start">
                <button
                    type="button"
                    className="nodrag inline-flex items-center px-2 py-1 rounded border border-gray-600 bg-gray-800 text-xs text-white hover:bg-gray-700"
                    onClick={(e) => {
                        e.stopPropagation();
                        onClearGrid();
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    aria-label="Clear all steps"
                >
                    Clear grid
                </button>
            </div>
        </div>
    );
}
