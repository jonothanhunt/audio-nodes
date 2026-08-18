//! State-variable filter (Zavalishin's "topology-preserving transform" design, as in
//! *The Art of VA Filter Design*).
//!
//! Chosen over the classic Chamberlin SVF because it stays stable even when cutoff and
//! resonance change every sample — exactly what happens when a modulation source (an LFO,
//! a value node) drives Cutoff, or when the smoothed control is still ramping. A naive
//! design can blow up under that; this one can't. It also produces low-pass, band-pass and
//! high-pass simultaneously from one set of state, so a single filter instance can serve
//! any of them.

use std::f32::consts::PI;

pub struct FilterOutputs {
    pub low: f32,
    pub band: f32,
    pub high: f32,
}

#[derive(Clone, Copy)]
pub struct StateVariableFilter {
    sample_rate: f32,
    ic1eq: f32,
    ic2eq: f32,
}

impl StateVariableFilter {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            sample_rate,
            ic1eq: 0.0,
            ic2eq: 0.0,
        }
    }

    /// Clear internal state. Used when a voice restarts from silence, so the filter does
    /// not carry over a tail from whatever was playing before.
    pub fn reset(&mut self) {
        self.ic1eq = 0.0;
        self.ic2eq = 0.0;
    }

    /// Process one sample. `cutoff_hz` and `q` are read fresh every call, so the caller is
    /// free to modulate them per sample (typically from a `Smoothed`) without restarting
    /// the filter or risking instability.
    #[inline]
    pub fn process(&mut self, input: f32, cutoff_hz: f32, q: f32) -> FilterOutputs {
        // Keep g finite as cutoff approaches Nyquist; tan() diverges at pi/2.
        let nyquist = self.sample_rate * 0.49;
        let cutoff = cutoff_hz.clamp(10.0, nyquist);
        let g = (PI * cutoff / self.sample_rate).tan();
        let k = 1.0 / q.max(0.05);
        let a1 = 1.0 / (1.0 + g * (g + k));
        let a2 = g * a1;
        let a3 = g * a2;

        let v3 = input - self.ic2eq;
        let v1 = a1 * self.ic1eq + a2 * v3;
        let v2 = self.ic2eq + a2 * self.ic1eq + a3 * v3;
        self.ic1eq = 2.0 * v1 - self.ic1eq;
        self.ic2eq = 2.0 * v2 - self.ic2eq;

        FilterOutputs {
            low: v2,
            band: v1,
            high: input - k * v1 - v2,
        }
    }
}

/// Map a 0..1 "Resonance" knob to filter Q.
///
/// Squared rather than linear: resonance is perceived logarithmically, so a linear mapping
/// spends most of the knob's travel on barely-audible change and crams the interesting
/// "starts to whistle" range into the last few percent. The square gives that range more
/// room. The ceiling (18) is high enough to self-oscillate near-audibly without the TPT
/// design's stability margin being a concern.
#[inline]
pub fn resonance_to_q(resonance: f32) -> f32 {
    const MIN_Q: f32 = 0.5;
    const MAX_Q: f32 = 18.0;
    let r = resonance.clamp(0.0, 1.0);
    MIN_Q + r * r * (MAX_Q - MIN_Q)
}
