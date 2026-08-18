/**
 * Curated CC0 / public-domain starter sounds for the Sampler node, fetched on demand rather
 * than bundled into the app. Every URL and license here was verified directly — not
 * assumed — before being added (see docs/PLAN.md, "Sampler + portable assets" for the
 * research trail): the repo's own LICENSE file was read, and each raw.githubusercontent.com
 * URL was checked to actually resolve and to send `access-control-allow-origin: *`, which is
 * what makes it fetchable straight from browser JS with no proxy.
 *
 * One representative file per instrument is enough for a "starter sound" — it demonstrates
 * the auto-pitch-scaling Sampler across the whole keyboard from a single upload, which is
 * the point. Pulling a full multi-sample instrument (the piano source alone is 60+ files) on
 * every use would be a lot of fetching for what a starter preset needs to do.
 */

export interface StarterSound {
    id: string;
    name: string;
    /** Root MIDI note the file was recorded at — known from the source, not guessed. */
    rootMidi: number;
    url: string;
    /** Where it came from and its license, shown in the UI so the provenance stays visible. */
    source: string;
    license: "CC0-1.0";
}

const RAW = "https://raw.githubusercontent.com";

export const STARTER_SOUNDS: StarterSound[] = [
    {
        id: "kick",
        name: "Kick",
        rootMidi: 60,
        url: `${RAW}/Boochi44/free-drum-samples/main/drum-samples/01-hard-trap/kicks/hard-kick-01.wav`,
        source: "Boochi44/free-drum-samples",
        license: "CC0-1.0",
    },
    {
        id: "snare",
        name: "Snare",
        rootMidi: 60,
        url: `${RAW}/Boochi44/free-drum-samples/main/drum-samples/01-hard-trap/snares/hard-snare-01.wav`,
        source: "Boochi44/free-drum-samples",
        license: "CC0-1.0",
    },
    {
        id: "hihat",
        name: "Hi-Hat",
        rootMidi: 60,
        url: `${RAW}/Boochi44/free-drum-samples/main/drum-samples/01-hard-trap/hi-hats/hi-hat-closed-01.wav`,
        source: "Boochi44/free-drum-samples",
        license: "CC0-1.0",
    },
    {
        id: "piano",
        name: "Piano (C4)",
        rootMidi: 60, // C4
        url: `${RAW}/freepats/upright-piano-KW/main/samples/C4vL.flac`,
        source: "freepats/upright-piano-KW",
        license: "CC0-1.0",
    },
    {
        id: "ukulele",
        name: "Ukulele (C4)",
        rootMidi: 60, // C4
        url: `${RAW}/freepats/ukulele1/main/samples/C4.flac`,
        source: "freepats/ukulele1",
        license: "CC0-1.0",
    },
];
