"use client";

import React from "react";
import { NodeShell } from "@/components/editor/NodeShell";
import { NodeSpec } from "@/components/editor/types";
import { SequencerGrid, NOTE_NAMES } from "@/components/editor/SequencerGrid";
import { useConnectedParamChecker } from "@/hooks/editor/useConnectedParam";
import { useAudioManager } from "@core-audio/client/AudioManagerContext";

interface SequencerNodeData {
    length?: number;
    fromNote?: string;
    toNote?: string;
    rateMultiplier?: number;
    playing?: boolean;
    /** `steps[col][row]`: `0` = empty, `N` = a note starts at this column and lasts `N`
     * columns (piano-roll style — drag a note's right edge to lengthen it). Columns covered
     * by an earlier note's length store `0`, not their own value — only the start column
     * carries the length. Older saved projects stored plain booleans; those are read as
     * `true` = a one-step note, `false` = empty (see `normalizeGrid`). */
    steps?: number[][] | boolean[][];
    onParameterChange: (nodeId: string, parameter: string, value: string | number | boolean | number[][]) => void;
    onEmitMidi?: (
        sourceId: string,
        events: Array<{ data: [number, number, number]; atFrame?: number; atTimeMs?: number }>,
    ) => void;
    [k: string]: unknown;
}
interface SequencerNodeProps { id: string; selected?: boolean; data: SequencerNodeData; }


const OCTAVES = [0, 1, 2, 3, 4, 5, 6, 7] as const; // reasonable UI range
const NOTE_OPTIONS = OCTAVES.flatMap((oct) =>
    NOTE_NAMES.map((n) => `${n}${oct}`),
);

// Static portions of the spec (params, IO, help) — renderAfterParams is added
// dynamically in useMemo because it closes over rateHint and playingProp.
export const spec = {
    type: 'sequencer',
    params: [
        { key: 'fromNote', kind: 'select' as const, default: 'C4', label: 'From', options: NOTE_OPTIONS },
        { key: 'toNote', kind: 'select' as const, default: 'C5', label: 'To', options: NOTE_OPTIONS },
        { key: 'length', kind: 'number' as const, default: 16, min: 1, max: 64, step: 1, label: 'Length' },
        { key: 'playing', kind: 'bool' as const, default: false, label: 'Play' },
        { key: 'rateMultiplier', kind: 'select' as const, default: '1', label: 'Rate', options: ['0.25', '0.5', '1', '2', '4'] },
    ],
    inputs: [] as NodeSpec['inputs'],
    outputs: [{ id: 'midi-out', role: 'midi-out' as const, label: 'MIDI Out' }],
    help: {
        description: 'Step sequencer that emits MIDI notes on the global transport. Toggle grid cells to enable notes.',
        inputs: [
            { name: 'From/To', description: 'MIDI note range displayed.' },
            { name: 'Length', description: 'Steps per sequence (1–64).' },
            { name: 'Play', description: 'Quantized start/stop with global bar.' },
            { name: 'Rate', description: 'Speed multiplier vs global BPM.' },
        ],
        outputs: [{ name: 'MIDI Out', description: 'Emits Note On/Off each step.' }],
    },
} satisfies Omit<NodeSpec, 'renderAfterParams' | 'renderBeforeParams'>;

function noteToMidi(note: string): number {
    // Expect format like 'C4', 'G#3'
    const m = note.match(/^(C#?|D#?|E|F#?|G#?|A#?|B)(-?\d+)$/);
    if (!m) return 60; // fallback C4
    const [, name, oStr] = m as [string, (typeof NOTE_NAMES)[number], string];
    const idx = NOTE_NAMES.indexOf(name);
    const octave = parseInt(oStr, 10);
    if (idx < 0 || Number.isNaN(octave)) return 60;
    // MIDI formula: C-1 = 0 => midi = (octave + 1) * 12 + idx
    return (octave + 1) * 12 + idx;
}

export default function SequencerNode({ id, data, selected }: SequencerNodeProps) {
    const { onParameterChange } = data;
    const audioManager = useAudioManager();
    const isConnected = useConnectedParamChecker(id);
    const playingIsConnected = isConnected('playing');

    // When 'playing' is driven by a connected Bool node, track the live modulated value
    // from the worklet's modPreview events — this keeps the UI in sync with the actual state.
    const [modulatedPlaying, setModulatedPlaying] = React.useState<boolean | undefined>(undefined);
    React.useEffect(() => {
        if (!playingIsConnected) { setModulatedPlaying(undefined); return; }
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail as { nodeId: string; data: Record<string, unknown> };
            if (!detail || detail.nodeId !== id) return;
            const v = detail.data?.playing;
            if (typeof v === 'boolean') setModulatedPlaying(v);
        };
        window.addEventListener('audioNodesNodeRendered', handler as EventListener);
        return () => window.removeEventListener('audioNodesNodeRendered', handler as EventListener);
    }, [id, playingIsConnected]);

    // Defaults
    const initRef = React.useRef(false);
    React.useEffect(() => {
        if (initRef.current) return;
        initRef.current = true;
        const ensure = (key: keyof SequencerNodeData, def: string | number | boolean) => {
            if ((data as Record<string, unknown>)[key] == null) onParameterChange(id, key as string, def);
        };
        ensure('length', 16);
        ensure('fromNote', 'C4');
        ensure('toNote', 'C5');
        ensure('rateMultiplier', 1);
        ensure('playing', false);
    }, [data, id, onParameterChange]);

    // Resolve explicit playing: prefer live modulated value when connected, else use data prop
    const playingProp = playingIsConnected
        ? (modulatedPlaying ?? data.playing ?? false)
        : (data.playing ?? false);

    const lengthProp = data.length ?? 16;
    const fromNoteProp = data.fromNote ?? 'C4';
    const toNoteProp = data.toNote ?? 'C5';

    const lengthClamped = Math.max(
        1,
        Math.min(
            64,
            Number.isFinite(Number(lengthProp)) ? Number(lengthProp) : 16,
        ),
    );

    const fromMidiRaw = noteToMidi(fromNoteProp);
    const toMidiRaw = noteToMidi(toNoteProp);
    const bottomMidi = Math.min(fromMidiRaw, toMidiRaw);
    const topMidi = Math.max(fromMidiRaw, toMidiRaw);
    const noteCount = topMidi - bottomMidi + 1; // inclusive

    // Helpers to build/normalize grids
    const makeGrid = React.useCallback(
        (cols: number, rows: number, val = 0): number[][] =>
            Array.from({ length: cols }, () =>
                Array.from({ length: rows }, () => val),
            ),
        [],
    );

    // Coerces legacy boolean-grid data (`true`/`false`, saved before note lengths existed) to
    // `1`/`0` — every previously-"on" cell becomes a one-step note, same as it sounded before.
    const normalizeGrid = React.useCallback(
        (cols: number, rows: number, src?: (number | boolean)[][]): number[][] => {
            if (!Array.isArray(src)) return makeGrid(cols, rows, 0);
            const out = makeGrid(cols, rows, 0);
            for (let c = 0; c < cols; c++) {
                for (let r = 0; r < rows; r++) {
                    const v = src[c]?.[r];
                    out[c][r] = typeof v === "number" ? Math.max(0, v) : v ? 1 : 0;
                }
            }
            return out;
        },
        [makeGrid],
    );

    // Finds the note (if any) covering (colIdx, rowIdx) — either starting there or reached by
    // an earlier column's length — and returns its start column, or null if the cell is empty.
    const findNoteStart = React.useCallback(
        (grid: number[][], colIdx: number, rowIdx: number): number | null => {
            for (let c = colIdx; c >= 0; c--) {
                const len = grid[c]?.[rowIdx] ?? 0;
                if (len > 0) return c + len > colIdx ? c : null;
            }
            return null;
        },
        [],
    );

    // Steps grid state initialized from data.steps if present
    const [steps, setSteps] = React.useState<number[][]>(() =>
        normalizeGrid(
            lengthClamped,
            noteCount,
            Array.isArray(data.steps) ? data.steps : undefined,
        ),
    );

    // On first mount, if steps were absent, persist a default grid once after paint
    const didPersistRef = React.useRef(false);
    React.useEffect(() => {
        if (!didPersistRef.current) {
            if (!Array.isArray(data.steps)) {
                const def = normalizeGrid(lengthClamped, noteCount, undefined);
                onParameterChange(id, "steps", def);
            }
            didPersistRef.current = true;
        }
    }, [data.steps, id, lengthClamped, normalizeGrid, noteCount, onParameterChange]);

    // Playhead state, driven purely by the worklet's step notifications now — note emission
    // itself happens inside the worklet (see _sequencerAdvanceToStep in the worklet), which
    // computes note on/off directly from the step grid at the moment a step is reached
    // instead of round-tripping through a React render with no timing information attached.
    // This state is UI-only: which column to highlight.
    const [currentStep, setCurrentStep] = React.useState(-1);

    React.useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail as { nodeId: string; stepIndex: number };
            if (!detail || detail.nodeId !== id) return;
            setCurrentStep(detail.stepIndex);
        };
        window.addEventListener("audioNodesSequencerStep", handler as EventListener);
        return () => window.removeEventListener("audioNodesSequencerStep", handler as EventListener);
    }, [id]);

    // Clear the playhead highlight when stopped. Sending note-offs on stop is the worklet's
    // job (its setSequencerPlay/param-modulation handlers already do it from the note set
    // they were tracking) — nothing to do here beyond the UI.
    React.useEffect(() => {
        if (!playingProp) setCurrentStep(-1);
    }, [playingProp]);

    // Adjust steps when length or note range change (preserve absolute MIDI notes)
    const prevRangeRef = React.useRef<{ bottomMidi: number; topMidi: number }>({
        bottomMidi,
        topMidi,
    });
    const lastMappedRef = React.useRef<number[][] | null>(null);

    React.useEffect(() => {
        setSteps((prev) => {
            const prevBottom = prevRangeRef.current.bottomMidi;
            const newCols = lengthClamped;
            const newRows = noteCount;
            const next = makeGrid(newCols, newRows, 0);
            const colsToCopy = Math.min(prev.length, newCols);
            for (let c = 0; c < colsToCopy; c++) {
                const prevCol = prev[c] || [];
                for (let r = 0; r < prevCol.length; r++) {
                    const len = prevCol[r] || 0;
                    if (len <= 0) continue;
                    const midi = prevBottom + r; // absolute MIDI of this cell in old grid
                    const newRow = midi - bottomMidi; // map to new grid row index
                    if (newRow >= 0 && newRow < newRows) {
                        // Clamp so a note's length never claims to reach past the new width.
                        next[c][newRow] = Math.min(len, newCols - c);
                    }
                }
            }
            lastMappedRef.current = next;
            return next;
        });
        setCurrentStep(0);
        // update prev range refs for next remap
        prevRangeRef.current = { bottomMidi, topMidi };
        // persist mapped steps to parent after paint
        setTimeout(() => {
            if (lastMappedRef.current) {
                onParameterChange(id, "steps", lastMappedRef.current);
            }
        }, 0);
    }, [
        lengthClamped,
        bottomMidi,
        topMidi,
        noteCount,
        makeGrid,
        onParameterChange,
        id,
    ]);

    // Click an empty cell to add a new one-step note; click any cell covered by an existing
    // note (its start or its sustained tail) to delete that whole note — a piano-roll-style
    // "click to place/remove," distinct from dragging a note's edge to resize it.
    const toggleStep = (stepIdx: number, noteIdx: number) => {
        const next = normalizeGrid(lengthClamped, noteCount, steps);
        const startCol = findNoteStart(next, stepIdx, noteIdx);
        if (startCol !== null) {
            next[startCol][noteIdx] = 0;
        } else {
            next[stepIdx][noteIdx] = 1;
        }
        setSteps(next);
        // Persist after render to avoid updating parent during child render
        setTimeout(() => onParameterChange(id, "steps", next), 0);
    };

    // Drag a note's right edge to lengthen/shorten it. Clamped to at least one step, and to
    // stop short of the next note already placed on the same row (notes never overlap).
    const resizeNote = (startCol: number, noteIdx: number, newLength: number) => {
        const next = normalizeGrid(lengthClamped, noteCount, steps);
        let maxLen = lengthClamped - startCol;
        for (let c = startCol + 1; c < lengthClamped; c++) {
            if (next[c][noteIdx] > 0) { maxLen = c - startCol; break; }
        }
        next[startCol][noteIdx] = Math.max(1, Math.min(newLength, maxLen));
        setSteps(next);
        setTimeout(() => onParameterChange(id, "steps", next), 0);
    };

    const handleClearGrid = () => {
        // Send an immediate NOTE_OFF for every note in range to avoid hangs — harmless if a
        // given note wasn't actually sounding, and simpler/more robust than working out which
        // ones were mid-sustain from the grid (a note's sustain doesn't have to start at the
        // current step under the piano-roll model).
        try {
            const emit = data.onEmitMidi as (
                sourceId: string,
                events: Array<{ data: [number, number, number] }>,
            ) => void;
            if (typeof emit === "function") {
                const channel = 0;
                const NOTE_OFF = 0x80 | channel;
                const events: Array<{ data: [number, number, number] }> = [];
                for (let noteIdx = 0; noteIdx < noteCount; noteIdx++) {
                    events.push({ data: [NOTE_OFF, bottomMidi + noteIdx, 0] });
                }
                if (events.length) emit(id, events);
            }
        } catch {
            /* ignore */
        }

        const cleared = makeGrid(lengthClamped, noteCount, 0);
        setSteps(cleared);
        setTimeout(() => onParameterChange(id, "steps", cleared), 0);
    };


    const [rateHint, setRateHint] = React.useState(false);

    const specWithGrid: NodeSpec = React.useMemo(() => ({
        ...spec,
        renderAfterParams: () => (
            rateHint && playingProp ? <div className="text-[10px] text-amber-400/80 -mt-1 mb-1">Rate change applies next beat</div> : null
        )
    }), [rateHint, playingProp]);

    // Wrapper to intercept play & rate changes for events + hint
    const handleParamChange = React.useCallback((nid: string, key: string, value: unknown) => {
        onParameterChange(nid, key, key === 'rateMultiplier' ? Number(value) : value as (string | number | boolean | number[][]));
        if (key === 'playing' && !playingIsConnected) {
            audioManager.setSequencerPlay(nid, !!value);
        } else if (key === 'rateMultiplier') {
            audioManager.setSequencerRate(nid, Number(value));
            setRateHint(true);
            window.setTimeout(() => setRateHint(false), 1600);
        }
    }, [onParameterChange, playingIsConnected, audioManager]);

    const grid = (
        <SequencerGrid
            noteCount={noteCount}
            bottomMidi={bottomMidi}
            lengthClamped={lengthClamped}
            playingProp={playingProp}
            currentStep={currentStep}
            steps={steps}
            toggleStep={toggleStep}
            onResizeNote={resizeNote}
            onClearGrid={handleClearGrid}
        />
    );

    return (
        <NodeShell
            id={id}
            data={data as unknown as Record<string, unknown>}
            spec={specWithGrid}
            selected={selected}
            onParameterChange={handleParamChange}
        >
            {grid}
        </NodeShell>
    );
}

