use crate::dsp::Smoothed;
use wasm_bindgen::prelude::*;

/// Same smoothing window as the other level controls (oscillator amplitude, reverb wet
/// mix) — fast enough to feel immediate, slow enough that automating gain doesn't zipper.
const GAIN_SMOOTHING_SEC: f32 = 0.008;

/// A single smoothed multiplier on an audio signal. Deliberately the simplest possible
/// node — no shaping, no state beyond the smoother — so it is cheap to insert anywhere a
/// patch needs a level trim or a mult point for a modulated gain.
#[wasm_bindgen]
pub struct GainNode {
    gain: Smoothed,
}

#[wasm_bindgen]
impl GainNode {
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> GainNode {
        GainNode {
            gain: Smoothed::new(1.0, GAIN_SMOOTHING_SEC, sample_rate),
        }
    }

    #[wasm_bindgen(setter)]
    pub fn set_gain(&mut self, gain: f32) {
        // Allows a bit of boost (up to +6 dB) as well as attenuation and full mute, rather
        // than clamping to the conventional 0..1 — a gain node whose only job is trimming
        // level is more useful if it can also make something louder.
        self.gain.set_target(gain.clamp(0.0, 2.0));
    }

    #[wasm_bindgen(getter)]
    pub fn gain(&self) -> f32 {
        self.gain.current()
    }

    pub fn process(&mut self, input: &[f32], output: &mut [f32]) {
        let n = input.len().min(output.len());
        if self.gain.is_settled() {
            let g = self.gain.current();
            for i in 0..n {
                output[i] = input[i] * g;
            }
            return;
        }
        for i in 0..n {
            output[i] = input[i] * self.gain.tick();
        }
    }
}
