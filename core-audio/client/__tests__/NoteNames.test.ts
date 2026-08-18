import { describe, it, expect } from 'vitest';
import { midiToNoteName, noteNameToMidi, parseNoteNameFromFilename } from '../audio/NoteNames';

describe('noteNameToMidi', () => {
    it('parses natural notes', () => {
        expect(noteNameToMidi('C4')).toBe(60);
        expect(noteNameToMidi('A4')).toBe(69);
        expect(noteNameToMidi('C-1')).toBe(0);
    });

    it('parses sharps and flats to the same pitch class', () => {
        expect(noteNameToMidi('C#4')).toBe(61);
        expect(noteNameToMidi('Db4')).toBe(61);
        expect(noteNameToMidi('A#3')).toBe(58);
        expect(noteNameToMidi('Bb3')).toBe(58);
    });

    it('is case-insensitive on the letter', () => {
        expect(noteNameToMidi('c4')).toBe(60);
        expect(noteNameToMidi('a#3')).toBe(58);
    });

    it('rejects garbage', () => {
        expect(noteNameToMidi('')).toBeNull();
        expect(noteNameToMidi('H4')).toBeNull(); // not a note letter
        expect(noteNameToMidi('C')).toBeNull(); // no octave
        expect(noteNameToMidi('hard-kick-01')).toBeNull();
    });

    it('rejects an octave that would fall outside the MIDI range', () => {
        expect(noteNameToMidi('C20')).toBeNull();
    });
});

describe('midiToNoteName', () => {
    it('round-trips with noteNameToMidi', () => {
        for (const midi of [0, 21, 60, 69, 61, 127]) {
            expect(noteNameToMidi(midiToNoteName(midi))).toBe(midi);
        }
    });

    it('formats middle C as C4', () => {
        expect(midiToNoteName(60)).toBe('C4');
    });
});

describe('parseNoteNameFromFilename', () => {
    it('parses the real FreePats Upright Piano KW convention (note + velocity-layer suffix)', () => {
        expect(parseNoteNameFromFilename('C4vL.flac')).toBe(60);
        expect(parseNoteNameFromFilename('D#3vH.flac')).toBe(51);
        expect(parseNoteNameFromFilename('A0vH.flac')).toBe(21);
    });

    it('parses a plain note-named file', () => {
        expect(parseNoteNameFromFilename('C4.wav')).toBe(60);
        expect(parseNoteNameFromFilename('A#3.wav')).toBe(58);
    });

    it('parses a note name embedded with separators', () => {
        expect(parseNoteNameFromFilename('Piano_C4_soft.wav')).toBe(60);
        expect(parseNoteNameFromFilename('piano-a3-loud.wav')).toBe(57);
        expect(parseNoteNameFromFilename('Ukulele C4.flac')).toBe(60);
    });

    it('does not false-positive on ordinary words containing note-like letters', () => {
        expect(parseNoteNameFromFilename('Cave.wav')).toBeNull();
        expect(parseNoteNameFromFilename('hard-kick-01.wav')).toBeNull();
        expect(parseNoteNameFromFilename('bounce-snare-03.wav')).toBeNull();
        expect(parseNoteNameFromFilename('open-hat-01.wav')).toBeNull();
    });

    it('does not match a run of digits that would fall outside the octave range', () => {
        expect(parseNoteNameFromFilename('Take2024.wav')).toBeNull();
    });

    it('returns null for a filename with no plausible note name', () => {
        expect(parseNoteNameFromFilename('my-recording.wav')).toBeNull();
        expect(parseNoteNameFromFilename('')).toBeNull();
    });

    it('ignores the file extension itself', () => {
        // Extensions here don't look like note names, but this guards against a future
        // extension (e.g. some codec named with a trailing letter+digit) being misread.
        expect(parseNoteNameFromFilename('sample.g2')).toBeNull();
    });
});
