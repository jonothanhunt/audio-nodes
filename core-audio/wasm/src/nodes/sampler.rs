use crate::dsp::{resonance_to_q, soft_clip, Smoothed, StateVariableFilter};
use wasm_bindgen::prelude::*;

const FILTER_SMOOTHING_SEC: f32 = 0.008;
const MIN_STAGE_SEC: f32 = 0.0015;
const STEAL_FADE_SEC: f32 = 0.002;

/// A loaded sample and the key range it answers to. `root_midi` is the MIDI note the
/// recording sounds correct at unpitched; other notes in `[low_midi, high_midi]` are played
/// by resampling relative to that root. For a single uploaded file (the common case —
/// GarageBand's Quick Sampler UX) this is one zone spanning the whole keyboard. For a
/// multi-file/folder upload, the main thread builds several zones with non-overlapping
/// ranges (nearest-neighbour partitioned around each detected root note) before sending
/// them over — this struct doesn't know or care which case it's in.
struct SampleZone {
    pcm: Vec<f32>, // mono
    sample_rate: f32,
    root_midi: u8,
    low_midi: u8,
    high_midi: u8,
    /// Playback region within `pcm`, in source frames — `start_frame` is where a fresh
    /// trigger starts reading, `end_frame` (exclusive) is where a one-shot ends or a loop
    /// wraps back to `start_frame`. Lets the UI's crop handles trim silence/noise off either
    /// end without needing a whole separate "trimmed copy" of the audio.
    start_frame: usize,
    end_frame: usize,
    loop_enabled: bool,
}

impl SampleZone {
    fn covers(&self, note: u8) -> bool {
        note >= self.low_midi && note <= self.high_midi
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Idle,
    Active,
    /// Fading the outgoing playback out before handing the voice to `pending_*`. Unlike the
    /// synth's oscillator, a sample can't be "continued" through a retrigger — restarting
    /// playback always means jumping the read head, which is only click-free if the
    /// envelope is faded to zero first. So here, *every* retrigger or steal goes through
    /// this stage; there's no separate "re-gate in place" path the way the synth has one.
    Stealing,
}

#[derive(Clone, Copy)]
struct Voice {
    note: u8,
    stage: Stage,
    key_down: bool,
    gate: bool,
    zone_index: usize,
    /// Fractional read position into the zone's PCM, in source samples.
    playhead: f64,
    /// Source-samples-per-output-sample, fixed for the life of the voice: derived once at
    /// trigger time from the played note vs the zone's root and the zone's own sample rate
    /// relative to the engine's. No glide — pitch doesn't move during playback.
    playback_rate: f64,
    env: f32,
    velocity: f32,

    // Set while `stage == Stealing`.
    pending_note: u8,
    pending_velocity: f32,
    pending_zone: usize,
}

impl Voice {
    fn new() -> Self {
        Self {
            note: 0,
            stage: Stage::Idle,
            key_down: false,
            gate: false,
            zone_index: 0,
            playhead: 0.0,
            playback_rate: 1.0,
            env: 0.0,
            velocity: 0.0,
            pending_note: 0,
            pending_velocity: 0.0,
            pending_zone: 0,
        }
    }

    #[inline]
    fn is_sounding(&self) -> bool {
        self.stage != Stage::Idle || self.env > 0.0
    }

    /// Start playback on a voice known to be silent — safe to jump the read head to 0
    /// because there's no prior signal for the jump to discontinue against.
    fn start_from_silence(&mut self, note: u8, zone_index: usize, velocity: f32, zone: &SampleZone, engine_sample_rate: f32) {
        self.note = note;
        self.stage = Stage::Active;
        self.key_down = true;
        self.gate = true;
        self.zone_index = zone_index;
        self.playhead = zone.start_frame as f64;
        let semitone_ratio = 2f32.powf((note as f32 - zone.root_midi as f32) / 12.0);
        self.playback_rate = (semitone_ratio * (zone.sample_rate / engine_sample_rate)) as f64;
        self.env = 0.0;
        self.velocity = velocity;
    }
}

#[wasm_bindgen]
pub struct SamplerNode {
    sample_rate: f32,
    zones: Vec<SampleZone>,
    gain: f32,
    attack: f32,
    decay: f32,
    sustain: f32,
    release: f32,
    max_voices: usize,
    voices: Vec<Voice>,
    steal_step: f32,

    filter: StateVariableFilter,
    cutoff: Smoothed,
    resonance: Smoothed,
}

#[wasm_bindgen]
impl SamplerNode {
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> SamplerNode {
        let max_voices = 8usize;
        SamplerNode {
            sample_rate,
            zones: Vec::new(),
            gain: 0.8,
            attack: 0.001,
            decay: 0.05,
            sustain: 1.0,
            release: 0.05,
            max_voices,
            voices: vec![Voice::new(); max_voices],
            steal_step: 1.0 / (STEAL_FADE_SEC * sample_rate).max(1.0),

            filter: StateVariableFilter::new(sample_rate),
            cutoff: Smoothed::new(20_000.0, FILTER_SMOOTHING_SEC, sample_rate),
            resonance: Smoothed::new(0.0, FILTER_SMOOTHING_SEC, sample_rate),
        }
    }

    /// Drop every loaded zone. Also force-silences every voice: a voice holding a
    /// `zone_index` into a zone list that's about to shrink out from under it would
    /// otherwise index out of bounds the next time `process` runs. This only happens at
    /// edit time (loading a new sample while something was still ringing) — a hard cut
    /// here is an acceptable trade for not risking a panic.
    #[wasm_bindgen]
    pub fn clear_zones(&mut self) {
        self.zones.clear();
        for v in self.voices.iter_mut() {
            v.stage = Stage::Idle;
            v.env = 0.0;
            v.gate = false;
        }
    }

    /// Append one zone. The main thread calls `clear_zones` then `add_zone` once per zone
    /// whenever the sampler's loaded sample(s) — or a zone's crop/loop settings — change;
    /// infrequent enough (upload, preset load, dragging a crop handle) that there's no need
    /// for an incremental diff API.
    ///
    /// `start_frac`/`end_frac` are fractions (0..1) of `pcm`'s length marking the playback
    /// region — the UI's crop handles. `loop_enabled` repeats that region for as long as the
    /// note is held instead of playing it once.
    #[wasm_bindgen]
    #[allow(clippy::too_many_arguments)]
    pub fn add_zone(
        &mut self,
        pcm: &[f32],
        sample_rate: f32,
        root_midi: u8,
        low_midi: u8,
        high_midi: u8,
        start_frac: f32,
        end_frac: f32,
        loop_enabled: bool,
    ) {
        let len = pcm.len();
        let start_frame = ((start_frac.clamp(0.0, 1.0) as f64) * len as f64) as usize;
        let end_frame = ((end_frac.clamp(0.0, 1.0) as f64) * len as f64) as usize;
        // Guard against an inverted or zero-width region (e.g. both handles dragged onto the
        // same sample) collapsing playback to nothing — fall back to the whole sample.
        let (start_frame, end_frame) = if end_frame > start_frame {
            (start_frame, end_frame)
        } else {
            (0, len)
        };
        self.zones.push(SampleZone {
            pcm: pcm.to_vec(),
            sample_rate: sample_rate.max(1.0),
            root_midi,
            low_midi: low_midi.min(high_midi),
            high_midi: high_midi.max(low_midi),
            start_frame,
            end_frame,
            loop_enabled,
        });
    }

    fn find_zone_for_note(&self, note: u8) -> Option<usize> {
        self.zones.iter().position(|z| z.covers(note))
    }

    #[wasm_bindgen]
    pub fn note_on(&mut self, note: u8, velocity: u8) {
        let Some(zone_index) = self.find_zone_for_note(note) else {
            return; // no loaded zone answers to this note
        };
        let vel = (velocity as f32 / 127.0).clamp(0.0, 1.0);

        // Prefer restarting a voice already playing this exact note (retriggering the same
        // one-shot) over picking an arbitrary victim — keeps repeated hits on one note
        // predictable rather than sometimes stealing an unrelated note's voice.
        if let Some(v) = self.voices.iter_mut().find(|v| v.stage == Stage::Active && v.note == note) {
            v.stage = Stage::Stealing;
            v.gate = false;
            v.pending_note = note;
            v.pending_velocity = vel;
            v.pending_zone = zone_index;
            return;
        }

        if let Some(v) = self.voices.iter_mut().find(|v| !v.is_sounding()) {
            v.start_from_silence(note, zone_index, vel, &self.zones[zone_index], self.sample_rate);
            return;
        }

        let victim = self
            .voices
            .iter_mut()
            .filter(|v| v.stage != Stage::Stealing)
            .min_by(|a, b| a.env.total_cmp(&b.env));
        let Some(v) = victim else { return };
        v.stage = Stage::Stealing;
        v.gate = false;
        v.pending_note = note;
        v.pending_velocity = vel;
        v.pending_zone = zone_index;
    }

    #[wasm_bindgen]
    pub fn note_off(&mut self, note: u8) {
        for v in self.voices.iter_mut().filter(|v| v.stage == Stage::Active && v.note == note) {
            v.key_down = false;
            v.gate = false;
        }
    }

    /// Present so the worklet's generic MIDI-dispatch code (shared with SynthNode via
    /// structural typing) can treat both instruments the same way.
    #[wasm_bindgen]
    pub fn sustain_pedal(&mut self, _down: bool) {
        // No sustain-pedal concept for one-shot/looped sample playback; accepted and
        // ignored rather than omitted, so the worklet doesn't need to special-case which
        // instrument kind it's talking to.
    }

    #[wasm_bindgen]
    pub fn all_notes_off(&mut self) {
        for v in self.voices.iter_mut() {
            v.key_down = false;
            v.gate = false;
        }
    }

    #[wasm_bindgen]
    pub fn set_adsr(&mut self, attack: f32, decay: f32, sustain: f32, release: f32) {
        self.attack = attack.max(MIN_STAGE_SEC);
        self.decay = decay.max(MIN_STAGE_SEC);
        self.sustain = sustain.clamp(0.0, 1.0);
        self.release = release.max(MIN_STAGE_SEC);
    }

    #[wasm_bindgen]
    pub fn set_gain(&mut self, gain: f32) {
        self.gain = gain.clamp(0.0, 2.0);
    }

    #[wasm_bindgen]
    pub fn set_max_voices(&mut self, max: u32) {
        let max = max.clamp(1, 32) as usize;
        if max == self.max_voices {
            return;
        }
        self.max_voices = max;
        self.voices.resize_with(max, Voice::new);
    }

    #[wasm_bindgen]
    pub fn set_filter(&mut self, cutoff_hz: f32, resonance: f32) {
        self.cutoff.set_target(cutoff_hz.max(10.0));
        self.resonance.set_target(resonance.clamp(0.0, 1.0));
    }

    #[wasm_bindgen]
    pub fn is_active(&self) -> bool {
        self.voices.iter().any(|v| v.is_sounding())
    }

    #[wasm_bindgen]
    pub fn process(&mut self, output: &mut [f32]) {
        let dt = 1.0 / self.sample_rate;
        let attack_step = dt / self.attack;
        let decay_step = dt * ((1.0 - self.sustain) / self.decay);
        let release_step = dt * (1.0 / self.release);

        for sample in output.iter_mut() {
            let mut acc = 0.0f32;

            for v in self.voices.iter_mut() {
                if v.stage == Stage::Idle && v.env <= 0.0 {
                    continue;
                }
                // Defensive: a voice should never hold an out-of-range zone_index (clear_zones
                // resets every voice specifically to prevent this), but if it somehow did,
                // indexing self.zones would panic and take the whole engine down with it.
                if v.zone_index >= self.zones.len() {
                    v.stage = Stage::Idle;
                    v.env = 0.0;
                    continue;
                }

                if v.stage == Stage::Stealing {
                    v.env -= self.steal_step;
                    if v.env <= 0.0 {
                        let note = v.pending_note;
                        let vel = v.pending_velocity;
                        let zi = v.pending_zone;
                        v.env = 0.0;
                        v.start_from_silence(note, zi, vel, &self.zones[zi], self.sample_rate);
                    }
                } else if v.gate {
                    if v.env < 1.0 {
                        v.env = (v.env + attack_step).min(1.0);
                    } else if v.env > self.sustain {
                        v.env = (v.env - decay_step).max(self.sustain);
                    }
                } else {
                    v.env -= release_step;
                    if v.env <= 0.0 {
                        v.env = 0.0;
                        v.stage = Stage::Idle;
                    }
                }

                let zone = &self.zones[v.zone_index];
                let raw = read_interpolated(&zone.pcm, v.playhead);
                acc += raw * v.env * v.velocity;

                // Advance the read head for next sample; detect end-of-region here (the
                // zone's cropped `[start_frame, end_frame)`, not necessarily the whole
                // sample) so an exhausted one-shot's voice is reclaimed rather than silently
                // sitting on whatever gate/sustain state it was in when the audio ran out —
                // you can't sustain audio that isn't there.
                v.playhead += v.playback_rate;
                if v.playhead >= zone.end_frame as f64 {
                    let region_len = (zone.end_frame - zone.start_frame) as f64;
                    if zone.loop_enabled && region_len > 0.0 {
                        let overshoot = (v.playhead - zone.start_frame as f64) % region_len;
                        v.playhead = zone.start_frame as f64 + overshoot;
                    } else {
                        v.stage = Stage::Idle;
                        v.env = 0.0;
                    }
                }
            }

            let cutoff = self.cutoff.tick();
            let q = resonance_to_q(self.resonance.tick());
            let filtered = self.filter.process(acc, cutoff, q).low;

            let s = soft_clip(filtered * self.gain);
            *sample = if s.is_finite() { s } else { 0.0 };
        }
    }
}

/// Linear-interpolated read from a mono PCM buffer at a fractional index. Adequate quality
/// for a first pass — a higher-order (cubic/sinc) interpolator would reduce aliasing on
/// large pitch shifts, but that's a quality upgrade, not a correctness one.
#[inline]
fn read_interpolated(pcm: &[f32], position: f64) -> f32 {
    if pcm.is_empty() {
        return 0.0;
    }
    let idx = position.floor() as usize;
    if idx >= pcm.len() {
        return 0.0;
    }
    if idx + 1 >= pcm.len() {
        return pcm[idx];
    }
    let frac = (position - idx as f64) as f32;
    let a = pcm[idx];
    let b = pcm[idx + 1];
    a + (b - a) * frac
}
