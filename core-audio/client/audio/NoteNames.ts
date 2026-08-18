/**
 * Note-name <-> MIDI conversion, and a permissive filename parser for multi-sample folder
 * uploads.
 *
 * The filename convention comes straight from real SFZ instruments: verified against
 * FreePats' CC0 Upright Piano KW sample set (github.com/freepats/upright-piano-KW), whose
 * files are named like `C4vL.flac`, `D#3vH.flac` — note name, octave, optional
 * velocity-layer suffix. Parsing filenames this way rather than a full SFZ opcode parser
 * covers the common case (a folder of note-named samples) without the surface area of
 * lokey/hikey/pitch_keycenter/velocity-layer opcodes.
 */

const NOTE_NAME_ORDER = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_TO_SHARP: Record<string, string> = {
    Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#",
};

/** Strict full-string parse, e.g. "C4" or "F#3". Returns null rather than guessing. */
export function noteNameToMidi(note: string): number | null {
    const m = /^([A-Ga-g])(#|b)?(-?\d{1,2})$/.exec(note.trim());
    if (!m) return null;
    let name = m[1].toUpperCase();
    if (m[2] === "#") name += "#";
    else if (m[2] === "b") name = FLAT_TO_SHARP[name + "b"] ?? name;
    const idx = NOTE_NAME_ORDER.indexOf(name);
    const octave = parseInt(m[3], 10);
    if (idx < 0 || Number.isNaN(octave)) return null;
    const midi = (octave + 1) * 12 + idx;
    return midi >= 0 && midi <= 127 ? midi : null;
}

export function midiToNoteName(midi: number): string {
    const clamped = Math.max(0, Math.min(127, Math.round(midi)));
    const octave = Math.floor(clamped / 12) - 1;
    return `${NOTE_NAME_ORDER[clamped % 12]}${octave}`;
}

// Note letter + optional accidental + 1-2 digit (optionally negative) octave, bounded so it
// doesn't match as a substring of a longer run of letters/digits (e.g. "Cave10.wav" must not
// match "C" — the lookbehind/lookahead require a non-alphanumeric or string boundary). A
// trailing `v...` is allowed and consumed before that boundary check: real libraries suffix
// the note name with a velocity-layer marker (FreePats' `C4vL.flac`, `D#3vH.flac`) directly
// against the octave digit, with no separator — without this, "C4vL" fails the boundary
// check because "v" isn't a boundary character, and the note is missed entirely.
const FILENAME_NOTE_PATTERN =
    /(?:^|[^A-Za-z0-9])([A-Ga-g])(#|b)?(-?\d{1,2})(?:v[A-Za-z0-9]*)?(?=[^0-9A-Za-z]|$)/g;

/**
 * Best-effort extraction of a note name from an uploaded filename, for auto-mapping a
 * multi-file/folder drop into sampler zones. Returns the first plausible match — real
 * sample libraries put the note name right in the basename, so ambiguity in practice is
 * rare — or null if nothing in the filename looks like a note name.
 */
export function parseNoteNameFromFilename(filename: string): number | null {
    const base = filename.replace(/\.[A-Za-z0-9]+$/, ""); // drop the extension
    FILENAME_NOTE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FILENAME_NOTE_PATTERN.exec(base))) {
        const candidate = `${match[1]}${match[2] ?? ""}${match[3]}`;
        const midi = noteNameToMidi(candidate);
        if (midi !== null) return midi;
    }
    return null;
}
