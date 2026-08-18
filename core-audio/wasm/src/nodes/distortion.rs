use crate::dsp::{soft_clip, Smoothed};
use wasm_bindgen::prelude::*;

const PARAM_SMOOTHING_SEC: f32 = 0.008;

/// Drive gain range. 1.0 is unity (soft_clip is transparent well under its ±1 knee at
/// unity level for typical signals); 30 pushes hard into saturation.
const MAX_DRIVE: f32 = 30.0;

/// Saturation/overdrive: boost the signal (`drive`), run it through the same soft clipper
/// the synth already uses to tame its mix (A5), then normalise back down (`output`) so
/// cranking drive doesn't just get progressively louder — it gets progressively more
/// saturated at a controllable level.
#[wasm_bindgen]
pub struct DistortionNode {
    drive: Smoothed,
    output: Smoothed,
}

#[wasm_bindgen]
impl DistortionNode {
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> DistortionNode {
        DistortionNode {
            drive: Smoothed::new(1.0, PARAM_SMOOTHING_SEC, sample_rate),
            output: Smoothed::new(1.0, PARAM_SMOOTHING_SEC, sample_rate),
        }
    }

    #[wasm_bindgen(setter)]
    pub fn set_drive(&mut self, drive: f32) {
        self.drive.set_target(drive.clamp(1.0, MAX_DRIVE));
    }

    #[wasm_bindgen(getter)]
    pub fn drive(&self) -> f32 {
        self.drive.current()
    }

    #[wasm_bindgen(setter)]
    pub fn set_output(&mut self, output: f32) {
        self.output.set_target(output.clamp(0.0, 1.0));
    }

    #[wasm_bindgen(getter)]
    pub fn output(&self) -> f32 {
        self.output.current()
    }

    pub fn process(&mut self, input: &[f32], output: &mut [f32]) {
        let n = input.len().min(output.len());
        for i in 0..n {
            let drive = self.drive.tick();
            let out_gain = self.output.tick();
            // soft_clip saturates smoothly starting around |x| > 1/3, so scaling the input
            // up by `drive` is what pushes it from "clean" into "crunchy" to "fuzzy".
            let s = soft_clip(input[i] * drive) * out_gain;
            output[i] = if s.is_finite() { s } else { 0.0 };
        }
    }
}
