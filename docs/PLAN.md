# Working plan

Live status for the current stretch of work, in the agreed priority order:

1. dependency refresh
2. clicks/pops + performance audit and fixes
3. roadmap features

Sessions may stop mid-stretch (credit limits). This file is the resume point: pick the
first unchecked item under the lowest-numbered incomplete phase. `docs/AUDIO-AUDIT.md`
holds the detailed reasoning behind every phase-2 item, keyed by the same IDs.

---

## Phase 1 — dependency refresh ✅ done

- [x] Next 15.4 → 16.3, React 19.1 → 19.2, lucide-react 0.539 → 1.31
- [x] `reactflow` 11 → `@xyflow/react` 12 (the old package is EOL)
- [x] TypeScript 6.0.3, vitest 4.1, esbuild 0.28, tailwind 4.3, `@types/*`
- [x] wasm-bindgen 0.2.108 → 0.2.127; dropped unused `js-sys`/`web-sys`; release profile
      with fat LTO
- [x] flat ESLint config off the eslintrc bridge; `npm run lint` / `npm run typecheck`
- [x] `npm audit` clean (was 12 findings, 3 critical)
- [x] Turbopack build (dead webpack WASM config removed)
- [x] vitest resolves `@core-audio` and runs `core-audio/**` specs — 50 tests pass, up
      from 14 with a broken suite
- [x] untracked 44 MB of `core-audio/wasm/target`; removed the unused duplicate
      `src/audio-engine-wasm/`; rewrote the broken `build-wasm.sh`

Deliberately **not** taken to latest, with reasons:

| Package | Held at | Why |
|---|---|---|
| `typescript` | 6.0.3 | 7.0.2 typechecks the project clean, but typescript-eslint does not support the TS 7 API yet ([typescript-eslint#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940)). Revisit when it lands. |
| `eslint` | 9.39.5 | `eslint-config-next` 16 bundles `eslint-plugin-react` 7.x, which still calls the `context.getFilename()` API that ESLint 10 removed. Revisit when eslint-plugin-react ships ESLint 10 support. |

---

## Phase 2 — clicks/pops and performance

Ordered by audible impact. IDs match `docs/AUDIO-AUDIT.md`.

### 2a. Click and pop sources ✅ done
- [x] A1 — per-sample smoothed speaker volume/mute (biggest single click)
- [x] A3 — fade nodes in/out on connect/disconnect; defer WASM teardown past the fade
- [x] A4 — stop hard-resetting synth envelope on retrigger; fast-release voice stealing
- [x] A5 — drop `1/voice_count` normalisation for fixed headroom + soft clip
- [x] A2 — master gain via `setTargetAtTime`
- [x] A7 — smooth oscillator amplitude and frequency in Rust
- [x] A8 — smooth reverb wet/feedback in Rust
- [x] A6 — 1.5 ms floor on envelope stage times
- [x] A9 — remove the `startRecording` double-connect (+6 dB and bypasses mute)

### 2b. Render-path correctness
- [x] B1 — per-block render cache; fan-out was rendering a node twice and doubling its
      pitch
- [x] B2 — pooled scratch buffers; nested reverbs were corrupting each other
- [x] B3 — sample-accurate MIDI; the synth now renders in segments split at event frames,
      and arp steps carry the sub-block frame they fell on
- [x] B7 — the shipped default project had an edge React Flow could not draw (stale
      `sourceHandle`), so one cable was invisible on first load
- [x] B6 — sequencer notes are now computed inside the worklet (`_sequencerAdvanceToStep`,
      mirroring the arp's `_arpApplyOutputSet`), not round-tripped through a React render.
      Verified live with a bare `AudioContext` wired straight to the worklet — no React
      page at all — and the sequencer still played correctly-timed notes.
- [x] B5 — the Synth's **Cutoff**/**Resonance** now drive a real state-variable filter
      (`core-audio/wasm/src/dsp/filter.rs`), and **Preset** writes a param bundle once on
      selection. Verified live: 300 Hz cutoff measured ~15× quieter than 18 kHz on the same
      note.
- [ ] B4 — stereo path and a real reverb topology (defer to the effects roadmap)

### 2c. Audio-thread and message-port cost ✅ done
- [x] C1 — precomputed render plan instead of re-deriving the graph every block
- [x] C2 — reuse param-modulation scratch objects
- [x] C3 — mutate value/logic nodes in place instead of spreading 4× per block
- [x] C4 — batch and throttle `modPreview` to ~30 Hz
- [x] C5 — stop re-pushing every node to the worklet on every drag frame
- [x] C6 — delete the unused `ack*` messages
- [ ] C7 — batch capture blocks while recording (partial; low priority)

### 2d. UI render layer (no visual/UX change)
- [ ] D1 — clear the 16 `react-hooks` 7 warnings, then flip the rules back to `error`
- [ ] D2 — replace the `window` CustomEvent fan-out + `__MOD_PREVIEW_CACHE__` global with
      a per-node subscriber map in `AudioManager`
- [ ] D3 — pass node callbacks through `NodeUIProvider` context instead of rewriting every
      node's `data`

### 2e. Verification
- [x] Regression tests for the render plan, fade envelopes, and fan-out pitch — 89 vitest
      specs (up from 14, one suite of which was erroring) plus 45 native Rust DSP tests.
      `npm run test:all` runs both.
- [x] Measured in a real browser against the compiled WASM: fan-out now renders at 440 Hz
      instead of an octave up, mute and disconnect both fade to exactly zero with no step
      beyond the waveform's own slope, a four-note chord no longer ducks the notes already
      sounding, retriggering a held note does not click, the filter measurably attenuates,
      and the sequencer plays correctly-timed notes with zero React involvement. Full table
      in docs/AUDIO-AUDIT.md → "Verification". UI verified after the @xyflow migration too.
- [ ] Still worth a human listen — the measurements say the steps are gone, but ears catch
      things meters do not.
- [ ] CI workflow: lint + typecheck + test + wasm build (roadmap "Quality/Maintenance").
      Blocked on a decision: `.gitignore` currently ignores the whole `.github/` directory
      ("remove if you actually want workflows"), so a workflow file cannot be committed
      without un-ignoring it. Your call.

#### How phase 2 is tested

`core-audio/worklet/__tests__/harness.ts` loads the **compiled** worklet with stand-ins for
the worklet globals and fake WASM nodes, so the specs drive the code that actually ships
rather than a copy of it. The fake oscillator's sample counter doubles as its phase, which
is what makes the fan-out regression (B1) directly assertable. The Rust side is unit-tested
natively via `crate-type = ["cdylib", "rlib"]`; most of those tests assert a bound on the
maximum sample-to-sample step, which is the measurable form of "does not click".

---

## Phase 3 — roadmap features

In progress. Each node needs a Rust struct, a worklet case, a spec entry and a UI component
(`README.md` → "Authoring a Node"). Filter's DSP already landed inside the synth as part of
B5 (`core-audio/wasm/src/dsp/filter.rs`) — a standalone Filter node wrapping it is cheap
whenever it's wanted, just not built yet.

### 3a. Easy wins ✅ done
- [x] **Gain** — audio in → audio out through a single smoothed multiplier
      (`core-audio/wasm/src/nodes/gain.rs`), reusing `Smoothed` from the phase-2 work
      directly. Verified live: 0.25 gain measured RMS 0.0884 against unity's 0.3536 —
      ratio 0.2500004.
- [x] **Distortion / saturation** — drive + output params feeding the `soft_clip`
      primitive already used by the synth's mix stage (A5)
      (`core-audio/wasm/src/nodes/distortion.rs`). Verified live: drive 20 measured
      4.56× the RMS of drive 1 on the same tone.

### 3b. Sampler + portable assets

The larger piece of this phase. Requirements gathered from the user:
- GarageBand Quick-Sampler-style ease of use: drop a file (or drag-and-drop), the node
  auto-detects the root pitch and plays it back correctly-pitched across the keyboard —
  no manual key-mapping required for the common case.
- Look at open-source prior art for pitch detection and multi-sample/zone mapping (e.g. SFZ,
  common note-name-in-filename conventions) rather than reinventing it blind.
- Local-first: assets persist locally (no server), uploadable by the user, with a small set
  of curated CC0/public-domain starter one-shots fetchable on demand.
- **Portability is a hard requirement, not a nice-to-have**: project export must be a
  self-contained `.zip` (project.json + an assets folder with the actual audio), so a
  project can move to a different machine/browser with zero broken references.

Planned shape (subject to what the research step below turns up):
- [ ] Research pitch-detection algorithm choice and multi-sample zone conventions (task:
      "Research: sample playback UX and pitch-detection/mapping approach")
- [ ] Local asset store: IndexedDB-backed, content-addressed, with object URLs for playback;
      drag-and-drop + file-picker upload UI
- [ ] Sampler Rust node: one-shot/loop playback, pitched by resampling to the target MIDI
      note relative to a root note, reusing the existing envelope/ADSR shape from SynthNode
- [ ] Curated CC0 starter one-shots, fetched on demand rather than bundled into the app
- [ ] Project export/import as `.zip` — `project.json` + `assets/*`, restoring assets into
      the local store on import

Deferred until the above lands: chorus/flanger/phaser, EQ/compressor, offline render, mod
matrix, scale quantiser, clock node, SIMD exploration, standalone Filter/Mixer/Meter nodes,
ADSR envelope-generator node, Delay (wants the stereo path from B4 first).
