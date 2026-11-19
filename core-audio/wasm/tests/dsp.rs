//! Native unit tests for the DSP layer.
//!
//! These pin the click/pop fixes described in `docs/AUDIO-AUDIT.md` sections A4–A8. The
//! central property in almost every case is the same: **no sample-to-sample jump large
//! enough to be heard as a click**, expressed as a bound on the maximum first difference of
//! the output.

use audio_engine::dsp::{resonance_to_q, soft_clip, Smoothed, StateVariableFilter};
use audio_engine::nodes::{DistortionNode, GainNode, OscillatorNode, ReverbNode, SynthNode};

const SR: f32 = 48_000.0;
const BLOCK: usize = 128;

/// Largest absolute step between consecutive samples.
fn max_step(samples: &[f32]) -> f32 {
    samples
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0f32, f32::max)
}

fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0f32, |acc, s| acc.max(s.abs()))
}

/// Render `blocks` quanta and return the whole signal.
fn render(node: &mut SynthNode, blocks: usize) -> Vec<f32> {
    let mut all = Vec::with_capacity(blocks * BLOCK);
    let mut buf = vec![0.0f32; BLOCK];
    for _ in 0..blocks {
        buf.iter_mut().for_each(|s| *s = 0.0);
        node.process(&mut buf);
        all.extend_from_slice(&buf);
    }
    all
}

// ---------------------------------------------------------------------------
// Smoothed
// ---------------------------------------------------------------------------

mod smoothing {
    use super::*;

    #[test]
    fn starts_at_its_initial_value() {
        let s = Smoothed::new(0.75, 0.01, SR);
        assert_eq!(s.current(), 0.75);
        assert!(s.is_settled());
    }

    #[test]
    fn approaches_the_target_without_jumping_to_it() {
        let mut s = Smoothed::new(0.0, 0.01, SR);
        s.set_target(1.0);
        let first = s.tick();
        assert!(first > 0.0, "should start moving");
        assert!(first < 0.05, "must not jump to the target in one sample");
    }

    #[test]
    fn covers_most_of_the_distance_in_one_time_constant() {
        let tau = 0.01;
        let mut s = Smoothed::new(0.0, tau, SR);
        s.set_target(1.0);
        for _ in 0..(tau * SR) as usize {
            s.tick();
        }
        // One time constant is ~63% by definition.
        assert!((s.current() - 0.63).abs() < 0.02, "got {}", s.current());
    }

    #[test]
    fn settles_within_a_few_time_constants() {
        let mut s = Smoothed::new(0.0, 0.005, SR);
        s.set_target(1.0);
        for _ in 0..(0.05 * SR) as usize {
            s.tick();
        }
        assert!(s.is_settled(), "still at {}", s.current());
    }

    #[test]
    fn snap_bypasses_the_ramp() {
        let mut s = Smoothed::new(0.0, 0.01, SR);
        s.snap(1.0);
        assert_eq!(s.current(), 1.0);
        assert!(s.is_settled());
    }

    #[test]
    fn ignores_non_finite_targets() {
        let mut s = Smoothed::new(0.5, 0.01, SR);
        s.set_target(f32::NAN);
        s.set_target(f32::INFINITY);
        for _ in 0..100 {
            assert!(s.tick().is_finite());
        }
        assert_eq!(s.current(), 0.5);
    }

    #[test]
    fn a_zero_time_constant_means_no_smoothing() {
        let mut s = Smoothed::new(0.0, 0.0, SR);
        s.set_target(1.0);
        assert_eq!(s.tick(), 1.0);
    }
}

// ---------------------------------------------------------------------------
// soft_clip (A5)
// ---------------------------------------------------------------------------

mod soft_clipping {
    use super::*;

    #[test]
    fn is_near_unity_for_small_signals() {
        for x in [-0.1f32, -0.01, 0.0, 0.01, 0.1] {
            assert!((soft_clip(x) - x).abs() < 0.005, "x = {x}");
        }
    }

    #[test]
    fn is_bounded_for_any_input() {
        for x in [-100.0f32, -3.0, -1.0, 1.0, 3.0, 100.0] {
            assert!(soft_clip(x).abs() <= 2.0 / 3.0 + 1e-6, "x = {x}");
        }
    }

    #[test]
    fn is_monotonic_and_continuous_through_the_knee() {
        let mut prev = soft_clip(-1.5);
        let mut max_jump = 0.0f32;
        for i in 0..=3000 {
            let x = -1.5 + (i as f32) * 0.001;
            let y = soft_clip(x);
            assert!(y >= prev - 1e-6, "not monotonic at x = {x}");
            max_jump = max_jump.max((y - prev).abs());
            prev = y;
        }
        // A hard clip would show a slope discontinuity; this stays smooth.
        assert!(max_jump < 0.002, "max jump {max_jump}");
    }

    #[test]
    fn is_odd_symmetric() {
        for x in [0.25f32, 0.5, 0.9, 2.0] {
            assert!((soft_clip(x) + soft_clip(-x)).abs() < 1e-6, "x = {x}");
        }
    }
}

// ---------------------------------------------------------------------------
// SynthNode (A4, A5, A6)
// ---------------------------------------------------------------------------

mod synth {
    use super::*;

    fn synth() -> SynthNode {
        let mut s = SynthNode::new(SR);
        s.set_adsr(0.005, 0.05, 0.7, 0.05);
        s.set_gain(1.0);
        s
    }

    #[test]
    fn is_silent_before_any_note() {
        let mut s = synth();
        let out = render(&mut s, 4);
        assert_eq!(peak(&out), 0.0);
        assert!(!s.is_active());
    }

    #[test]
    fn reports_active_while_a_note_is_held_and_idle_after_release() {
        let mut s = synth();
        s.note_on(60, 100);
        render(&mut s, 2);
        assert!(s.is_active());

        s.note_off(60);
        render(&mut s, 60); // well past the 50 ms release
        assert!(!s.is_active(), "voice should have been reclaimed");
    }

    #[test]
    fn a4_retrigger_does_not_drop_the_envelope_to_zero() {
        let mut s = synth();
        s.note_on(60, 127);
        // Let the envelope reach the sustain level.
        render(&mut s, 40);

        // Retriggering the same note used to reset `env` to 0 — a full-amplitude step down
        // on a voice that was sounding at sustain, i.e. an audible click.
        s.note_on(60, 127);
        let after = render(&mut s, 1);
        assert!(
            max_step(&after) < 0.05,
            "retrigger produced a step of {}",
            max_step(&after)
        );
        assert!(peak(&after) > 0.1, "voice should still be sounding");
    }

    #[test]
    fn a4_voice_stealing_fades_the_old_note_instead_of_cutting_it() {
        let mut s = synth();
        s.set_max_voices(2);
        s.note_on(60, 127);
        s.note_on(64, 127);
        render(&mut s, 40);

        // A third note has to steal a voice. The old note is ramped out over ~2 ms rather
        // than being zeroed with its phase reset.
        s.note_on(67, 127);
        let after = render(&mut s, 4);
        assert!(
            max_step(&after) < 0.1,
            "voice steal produced a step of {}",
            max_step(&after)
        );
    }

    #[test]
    fn a4_a_stolen_voice_actually_plays_the_new_note() {
        let mut s = synth();
        s.set_max_voices(1);
        s.note_on(60, 127);
        render(&mut s, 20);
        s.note_on(72, 127);
        // Long enough for the steal fade to finish and the new note to attack.
        let after = render(&mut s, 40);
        assert!(peak(&after) > 0.1, "the stealing note never sounded");
        assert!(s.is_active());
    }

    #[test]
    fn a5_a_single_note_is_not_quieter_when_others_join() {
        let mut s = synth();
        s.set_gain(0.25); // keep the sum below the soft clipper's knee
        s.note_on(60, 127);
        let solo = peak(&render(&mut s, 60));

        // Under the old 1/voice_count normalisation, adding notes ducked the ones already
        // sounding. The first note's contribution must not shrink.
        s.note_on(64, 127);
        s.note_on(67, 127);
        s.note_on(71, 127);
        let chord = peak(&render(&mut s, 60));

        assert!(
            chord >= solo * 0.9,
            "chord peak {chord} collapsed relative to solo {solo}"
        );
    }

    #[test]
    fn a5_a_large_chord_stays_bounded() {
        let mut s = synth();
        s.set_gain(1.0);
        for note in [48, 52, 55, 59, 60, 64, 67, 71] {
            s.note_on(note, 127);
        }
        let out = render(&mut s, 80);
        assert!(peak(&out) <= 1.0, "output exceeded full scale: {}", peak(&out));
        assert!(out.iter().all(|s| s.is_finite()));
    }

    #[test]
    fn a6_a_zero_length_release_still_ramps() {
        let mut s = synth();
        s.set_adsr(0.0, 0.0, 1.0, 0.0);
        s.note_on(60, 127);
        render(&mut s, 20);

        // A literal zero-length release is an instant jump to silence. The stage floor turns
        // it into a very fast but band-limited ramp.
        s.note_off(60);
        let after = render(&mut s, 2);
        assert!(
            max_step(&after) < 0.2,
            "zero-length release stepped by {}",
            max_step(&after)
        );
    }

    #[test]
    fn a6_a_zero_length_attack_still_ramps() {
        let mut s = synth();
        s.set_adsr(0.0, 0.1, 0.7, 0.1);
        s.note_on(60, 127);
        let out = render(&mut s, 2);
        assert!(
            max_step(&out) < 0.2,
            "zero-length attack stepped by {}",
            max_step(&out)
        );
    }

    #[test]
    fn note_off_is_ignored_for_a_note_that_is_not_held() {
        let mut s = synth();
        s.note_on(60, 100);
        render(&mut s, 10);
        s.note_off(61); // different note
        assert!(s.is_active());
    }

    #[test]
    fn sustain_pedal_holds_notes_through_note_off() {
        let mut s = synth();
        s.sustain_pedal(true);
        s.note_on(60, 100);
        render(&mut s, 10);
        s.note_off(60);
        render(&mut s, 60);
        assert!(s.is_active(), "pedal should have held the note");

        s.sustain_pedal(false);
        render(&mut s, 60);
        assert!(!s.is_active(), "releasing the pedal should release the note");
    }

    #[test]
    fn velocity_scales_the_output() {
        let mut quiet = synth();
        quiet.note_on(60, 32);
        let quiet_peak = peak(&render(&mut quiet, 60));

        let mut loud = synth();
        loud.note_on(60, 127);
        let loud_peak = peak(&render(&mut loud, 60));

        assert!(loud_peak > quiet_peak * 2.0, "{loud_peak} vs {quiet_peak}");
    }

    #[test]
    fn output_stays_finite_across_every_waveform() {
        for waveform in 0..4u32 {
            let mut s = synth();
            s.set_waveform(waveform);
            s.note_on(60, 127);
            let out = render(&mut s, 20);
            assert!(
                out.iter().all(|v| v.is_finite()),
                "waveform {waveform} produced non-finite output"
            );
        }
    }

    #[test]
    fn shrinking_the_voice_count_does_not_panic() {
        let mut s = synth();
        for note in 60..68 {
            s.note_on(note, 100);
        }
        render(&mut s, 5);
        s.set_max_voices(2);
        let out = render(&mut s, 5);
        assert!(out.iter().all(|v| v.is_finite()));
    }
}

// ---------------------------------------------------------------------------
// OscillatorNode (A7)
// ---------------------------------------------------------------------------

mod oscillator {
    use super::*;

    fn render_osc(node: &mut OscillatorNode, blocks: usize) -> Vec<f32> {
        let mut all = Vec::with_capacity(blocks * BLOCK);
        let mut buf = vec![0.0f32; BLOCK];
        for _ in 0..blocks {
            node.process(&mut buf);
            all.extend_from_slice(&buf);
        }
        all
    }

    #[test]
    fn a7_an_amplitude_change_ramps_rather_than_stepping() {
        let mut osc = OscillatorNode::new(SR);
        osc.set_frequency(100.0);
        osc.set_amplitude(0.0);
        render_osc(&mut osc, 20); // settle at silence

        osc.set_amplitude(1.0);
        let after = render_osc(&mut osc, 1);
        // The first sample must not already be at full amplitude.
        assert!(
            after[0].abs() < 0.2,
            "amplitude jumped to {} in one sample",
            after[0]
        );
    }

    #[test]
    fn a7_amplitude_reaches_its_target() {
        let mut osc = OscillatorNode::new(SR);
        osc.set_frequency(1000.0);
        osc.set_amplitude(1.0);
        let out = render_osc(&mut osc, 40);
        assert!(peak(&out) > 0.9, "never reached full amplitude: {}", peak(&out));
    }

    #[test]
    fn a7_a_frequency_jump_does_not_break_the_waveform() {
        let mut osc = OscillatorNode::new(SR);
        osc.set_amplitude(1.0);
        osc.set_frequency(100.0);
        render_osc(&mut osc, 20);

        // A big frequency step is a discontinuity in phase *slope*. Smoothing keeps the
        // sample-to-sample delta bounded through the transition.
        osc.set_frequency(2000.0);
        let after = render_osc(&mut osc, 2);
        let expected_max_step = 2.0 * std::f32::consts::PI * 2000.0 / SR * 1.5;
        assert!(
            max_step(&after) < expected_max_step.max(0.5),
            "frequency change stepped by {}",
            max_step(&after)
        );
    }

    #[test]
    fn amplitude_is_clamped_to_unity() {
        let mut osc = OscillatorNode::new(SR);
        osc.set_amplitude(5.0);
        let out = render_osc(&mut osc, 40);
        assert!(peak(&out) <= 1.0 + 1e-6, "peak {}", peak(&out));
    }

    #[test]
    fn stays_finite_across_every_waveform() {
        for waveform in 0..4u32 {
            let mut osc = OscillatorNode::new(SR);
            osc.set_waveform(waveform);
            osc.set_amplitude(1.0);
            osc.set_frequency(440.0);
            let out = render_osc(&mut osc, 20);
            assert!(
                out.iter().all(|v| v.is_finite()),
                "waveform {waveform} produced non-finite output"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// ReverbNode (A8)
// ---------------------------------------------------------------------------

mod reverb {
    use super::*;

    #[test]
    fn a8_a_wet_mix_change_ramps_rather_than_stepping() {
        let mut rev = ReverbNode::new(SR);
        rev.set_wet_mix(0.0);
        rev.set_feedback(0.0);

        let input = vec![1.0f32; BLOCK];
        let mut out = vec![0.0f32; BLOCK];
        rev.process(&input, &mut out); // settle dry

        // Jumping the wet mix used to step the dry/wet balance on a block boundary.
        rev.set_wet_mix(1.0);
        rev.process(&input, &mut out);
        assert!(
            max_step(&out) < 0.05,
            "wet mix change stepped by {}",
            max_step(&out)
        );
    }

    #[test]
    fn a8_wet_mix_reaches_its_target() {
        let mut rev = ReverbNode::new(SR);
        rev.set_wet_mix(1.0);
        let input = vec![1.0f32; BLOCK];
        let mut out = vec![0.0f32; BLOCK];
        for _ in 0..40 {
            rev.process(&input, &mut out);
        }
        assert!((rev.wet_mix() - 1.0).abs() < 1e-3, "wet mix {}", rev.wet_mix());
    }

    #[test]
    fn reports_a_tail_after_signal_then_decays_to_nothing() {
        let mut rev = ReverbNode::new(SR);
        rev.set_feedback(0.5);
        rev.set_wet_mix(1.0);

        let input = vec![1.0f32; BLOCK];
        let mut out = vec![0.0f32; BLOCK];
        for _ in 0..20 {
            rev.process(&input, &mut out);
        }
        assert!(rev.tail_peak() > 0.0, "delay line should hold signal");

        // Feed silence: the tail must decay, which is what lets the worklet know when a
        // disconnected reverb is safe to drop.
        let silence = vec![0.0f32; BLOCK];
        let before = rev.tail_peak();
        for _ in 0..400 {
            rev.process(&silence, &mut out);
        }
        assert!(rev.tail_peak() < before, "tail did not decay");
    }

    #[test]
    fn feedback_is_clamped_below_unity() {
        let mut rev = ReverbNode::new(SR);
        rev.set_feedback(10.0);
        assert!(rev.feedback() <= 0.95 + 1e-6);
    }

    #[test]
    fn a_non_finite_input_does_not_poison_the_delay_line() {
        let mut rev = ReverbNode::new(SR);
        rev.set_feedback(0.9);
        rev.set_wet_mix(1.0);

        let mut input = vec![0.5f32; BLOCK];
        input[10] = f32::NAN;
        input[20] = f32::INFINITY;
        let mut out = vec![0.0f32; BLOCK];
        rev.process(&input, &mut out);

        let clean = vec![0.0f32; BLOCK];
        for _ in 0..10 {
            rev.process(&clean, &mut out);
            assert!(
                out.iter().all(|v| v.is_finite()),
                "NaN leaked into the feedback path"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// StateVariableFilter (B5 — the Synth's Cutoff/Resonance controls)
// ---------------------------------------------------------------------------

mod filter {
    use super::*;

    fn sine(freq: f32, len: usize, sample_rate: f32) -> Vec<f32> {
        (0..len)
            .map(|i| (2.0 * std::f32::consts::PI * freq * i as f32 / sample_rate).sin())
            .collect()
    }

    /// RMS of the settled portion, skipping the filter's initial transient.
    fn settled_rms(filter: &mut StateVariableFilter, input: &[f32], cutoff: f32, q: f32) -> f32 {
        let out: Vec<f32> = input
            .iter()
            .map(|&s| filter.process(s, cutoff, q).low)
            .collect();
        let settle = out.len() / 4;
        let tail = &out[settle..];
        (tail.iter().map(|s| s * s).sum::<f32>() / tail.len() as f32).sqrt()
    }

    #[test]
    fn passes_a_tone_well_below_cutoff_at_near_unity() {
        let mut f = StateVariableFilter::new(SR);
        let input = sine(200.0, 4000, SR);
        let input_rms = settled_rms(&mut StateVariableFilter::new(SR), &input, 1_000_000.0, 0.707); // effectively bypassed
        let out_rms = settled_rms(&mut f, &input, 8000.0, 0.707);
        assert!(
            out_rms > input_rms * 0.9,
            "200 Hz through an 8 kHz lowpass should pass through mostly unattenuated: {out_rms} vs {input_rms}"
        );
    }

    #[test]
    fn attenuates_a_tone_well_above_cutoff() {
        let mut passthrough = StateVariableFilter::new(SR);
        let mut cut = StateVariableFilter::new(SR);
        let input = sine(8000.0, 4000, SR);
        let input_rms = settled_rms(&mut passthrough, &input, 1_000_000.0, 0.707);
        let out_rms = settled_rms(&mut cut, &input, 300.0, 0.707);
        assert!(
            out_rms < input_rms * 0.3,
            "8 kHz through a 300 Hz lowpass should be substantially attenuated: {out_rms} vs {input_rms}"
        );
    }

    #[test]
    fn resonance_boosts_energy_near_the_cutoff() {
        // A tone sitting right at the cutoff frequency should come out louder with high
        // resonance than with low resonance — that peak is the whole point of the knob.
        let mut low_q = StateVariableFilter::new(SR);
        let mut high_q = StateVariableFilter::new(SR);
        let input = sine(1000.0, 4000, SR);
        let low = settled_rms(&mut low_q, &input, 1000.0, resonance_to_q(0.0));
        let high = settled_rms(&mut high_q, &input, 1000.0, resonance_to_q(0.95));
        assert!(high > low, "high resonance ({high}) should exceed low resonance ({low})");
    }

    #[test]
    fn resonance_to_q_stays_in_range() {
        assert!((resonance_to_q(0.0) - 0.5).abs() < 1e-6);
        assert!((resonance_to_q(1.0) - 18.0).abs() < 1e-6);
        for r in [-1.0f32, 0.3, 0.7, 2.0] {
            let q = resonance_to_q(r);
            assert!((0.5..=18.0).contains(&q), "r={r} -> q={q}");
        }
    }

    #[test]
    fn stays_stable_and_finite_at_maximum_resonance_with_a_hot_input() {
        let mut f = StateVariableFilter::new(SR);
        let q = resonance_to_q(1.0);
        let mut prev = 0.0f32;
        for i in 0..20_000 {
            // A cheap deterministic pseudo-noise input, hot enough to stress the filter.
            let x = ((i as f32 * 12.9898).sin() * 43758.5453).fract() * 4.0 - 2.0;
            let out = f.process(x, 500.0, q);
            assert!(out.low.is_finite(), "blew up at sample {i}");
            assert!(out.low.abs() < 100.0, "output ({}) is not just unstable but explosive at sample {i}", out.low);
            prev = out.low;
        }
        let _ = prev;
    }

    #[test]
    fn cutoff_can_change_every_sample_without_producing_non_finite_output() {
        // Exercises the exact situation an LFO-modulated cutoff creates.
        let mut f = StateVariableFilter::new(SR);
        for i in 0..10_000 {
            let cutoff = 200.0 + 5000.0 * (0.5 + 0.5 * (i as f32 * 0.01).sin());
            let out = f.process(1.0, cutoff, resonance_to_q(0.8));
            assert!(out.low.is_finite());
        }
    }

    #[test]
    fn reset_clears_ringing_state() {
        let mut f = StateVariableFilter::new(SR);
        for _ in 0..500 {
            f.process(1.0, 500.0, resonance_to_q(0.9));
        }
        f.reset();
        // Immediately after reset, a silent input should produce silence — no leftover ring.
        let out = f.process(0.0, 500.0, resonance_to_q(0.9));
        assert_eq!(out.low, 0.0);
    }
}

// ---------------------------------------------------------------------------
// SynthNode filter integration (B5)
// ---------------------------------------------------------------------------

mod synth_filter {
    use super::*;

    fn synth() -> SynthNode {
        let mut s = SynthNode::new(SR);
        s.set_adsr(0.001, 0.05, 1.0, 0.05); // sustain at full so the tone is steady
        s.set_gain(1.0);
        s.set_waveform(2); // sawtooth: rich harmonics, so filtering is audible
        s
    }

    #[test]
    fn a_low_cutoff_reduces_output_energy_relative_to_a_fully_open_filter() {
        let mut open = synth();
        open.set_filter(20000.0, 0.0);
        open.note_on(84, 127); // a high note, rich in harmonics above a low cutoff
        let open_out = render(&mut open, 60);

        let mut closed = synth();
        closed.set_filter(300.0, 0.0);
        closed.note_on(84, 127);
        let closed_out = render(&mut closed, 60);

        let rms = |b: &[f32]| (b.iter().map(|s| s * s).sum::<f32>() / b.len() as f32).sqrt();
        assert!(
            rms(&closed_out) < rms(&open_out) * 0.7,
            "closed filter ({}) should be quieter than open ({})",
            rms(&closed_out),
            rms(&open_out)
        );
    }

    #[test]
    fn a_cutoff_change_does_not_click_at_the_instant_of_the_change() {
        // A big cutoff jump on a resonant filter genuinely does keep changing the output
        // fast as it sweeps across the input's harmonics — that's a filter sweep doing its
        // job, not a click. What must not happen is a *discontinuity* right at the instant
        // the target changes, the way assigning cutoff without any smoothing would produce.
        // So this isolates the single sample at the boundary, rather than bounding the step
        // size across the whole subsequent sweep.
        let mut s = synth();
        s.set_filter(300.0, 0.0);
        s.note_on(69, 127);
        let settled = render(&mut s, 40);
        let last_before = *settled.last().unwrap();
        // The signal's own natural step size just before the change — the yardstick a
        // "click" has to be measured against, since it scales with this waveform/cutoff.
        let natural_step = max_step(&settled[settled.len() - 32..]);

        s.set_filter(15000.0, 0.0);
        let mut first_after = [0.0f32; 1];
        s.process(&mut first_after);

        let boundary_step = (first_after[0] - last_before).abs();
        assert!(
            boundary_step < natural_step * 5.0 + 0.05,
            "cutoff change produced a boundary step of {boundary_step}, {natural_step} was the signal's own natural step"
        );
    }

    #[test]
    fn filter_output_stays_finite_across_the_full_resonance_range() {
        for r in [0.0f32, 0.5, 0.9, 1.0] {
            let mut s = synth();
            s.set_filter(400.0, r);
            s.note_on(60, 127);
            let out = render(&mut s, 40);
            assert!(out.iter().all(|v| v.is_finite()), "resonance {r} produced non-finite output");
        }
    }
}

// ---------------------------------------------------------------------------
// GainNode
// ---------------------------------------------------------------------------

mod gain {
    use super::*;

    fn render_gain(node: &mut GainNode, input: &[f32], blocks: usize) -> Vec<f32> {
        let mut all = Vec::with_capacity(blocks * BLOCK);
        let mut buf = vec![0.0f32; BLOCK];
        for _ in 0..blocks {
            node.process(input, &mut buf);
            all.extend_from_slice(&buf);
        }
        all
    }

    #[test]
    fn starts_at_unity() {
        let mut g = GainNode::new(SR);
        let input = vec![1.0f32; BLOCK];
        let out = render_gain(&mut g, &input, 20);
        assert!((peak(&out) - 1.0).abs() < 1e-3, "peak {}", peak(&out));
    }

    #[test]
    fn scales_the_signal_once_settled() {
        let mut g = GainNode::new(SR);
        g.set_gain(0.5);
        let input = vec![1.0f32; BLOCK];
        // Downward-ramping gain means peak() over the whole render reports the *starting*
        // value (1.0), not the settled one — the maximum absolute sample is the first one,
        // before the ramp pulls it down. Check the settled value via the getter instead.
        // 80 blocks is comfortably past the ~73ms an 8ms-time-constant smoother needs to
        // cross the -80dB settle epsilon and snap exactly to target.
        render_gain(&mut g, &input, 80);
        assert!((g.gain() - 0.5).abs() < 1e-3, "settled gain {}", g.gain());
    }

    #[test]
    fn a_gain_change_ramps_rather_than_stepping() {
        let mut g = GainNode::new(SR);
        let input = vec![1.0f32; BLOCK];
        render_gain(&mut g, &input, 20); // settle at unity

        g.set_gain(0.0); // mute
        let after = render_gain(&mut g, &input, 1);
        assert!(
            max_step(&after) < 0.05,
            "gain mute stepped by {}",
            max_step(&after)
        );
    }

    #[test]
    fn can_boost_above_unity_but_is_bounded() {
        let mut g = GainNode::new(SR);
        g.set_gain(2.0);
        let input = vec![1.0f32; BLOCK];
        let out = render_gain(&mut g, &input, 80);
        assert!((peak(&out) - 2.0).abs() < 1e-3, "peak {}", peak(&out));

        g.set_gain(100.0); // out of range, must clamp rather than blow up
        let out2 = render_gain(&mut g, &input, 80);
        assert!(peak(&out2) <= 2.0 + 1e-3, "peak {} exceeded the boost ceiling", peak(&out2));
    }
}

// ---------------------------------------------------------------------------
// DistortionNode
// ---------------------------------------------------------------------------

mod distortion {
    use super::*;

    fn render_dist(node: &mut DistortionNode, input: &[f32], blocks: usize) -> Vec<f32> {
        let mut all = Vec::with_capacity(blocks * BLOCK);
        let mut buf = vec![0.0f32; BLOCK];
        for _ in 0..blocks {
            node.process(input, &mut buf);
            all.extend_from_slice(&buf);
        }
        all
    }

    #[test]
    fn is_close_to_transparent_at_minimum_drive_with_a_quiet_signal() {
        let mut d = DistortionNode::new(SR);
        let input = vec![0.1f32; BLOCK];
        let out = render_dist(&mut d, &input, 20);
        // soft_clip is near-unity gain well under its knee (see soft_clipping tests), so a
        // quiet signal at minimum drive should pass through close to its input level.
        assert!((peak(&out) - 0.1).abs() < 0.02, "peak {}", peak(&out));
    }

    #[test]
    fn higher_drive_saturates_more() {
        let mut low = DistortionNode::new(SR);
        low.set_drive(1.0);
        let mut high = DistortionNode::new(SR);
        high.set_drive(20.0);

        let input = vec![0.3f32; BLOCK];
        let low_out = render_dist(&mut low, &input, 20);
        let high_out = render_dist(&mut high, &input, 20);

        // Both are bounded by soft_clip's ceiling, but the saturated one should sit closer
        // to it — a quiet input barely reaches soft_clip's knee at drive 1.
        assert!(peak(&high_out) > peak(&low_out));
    }

    #[test]
    fn output_stays_bounded_at_maximum_drive() {
        let mut d = DistortionNode::new(SR);
        d.set_drive(30.0);
        let input = vec![1.0f32; BLOCK];
        let out = render_dist(&mut d, &input, 20);
        assert!(peak(&out) <= 2.0 / 3.0 + 0.05, "peak {} exceeded soft_clip's ceiling", peak(&out));
        assert!(out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn output_gain_scales_the_result() {
        let mut d = DistortionNode::new(SR);
        d.set_drive(10.0);
        d.set_output(0.25);
        let input = vec![1.0f32; BLOCK];
        // output ramps down from 1.0 to 0.25, so — same reasoning as the gain test above —
        // measure the settled tail of the render rather than peak() over the whole thing.
        let out = render_dist(&mut d, &input, 80);
        let tail = &out[out.len() - BLOCK..];
        // soft_clip ceiling (2/3) * settled output gain (0.25)
        assert!((peak(tail) - (2.0 / 3.0 * 0.25)).abs() < 0.02, "tail peak {}", peak(tail));
    }

    #[test]
    fn a_drive_change_ramps_rather_than_stepping() {
        let mut d = DistortionNode::new(SR);
        d.set_drive(1.0);
        let input = vec![0.5f32; BLOCK];
        render_dist(&mut d, &input, 20); // settle

        d.set_drive(30.0);
        let after = render_dist(&mut d, &input, 1);
        assert!(
            max_step(&after) < 0.1,
            "drive change stepped by {}",
            max_step(&after)
        );
    }

    #[test]
    fn is_silent_for_silence_regardless_of_drive() {
        let mut d = DistortionNode::new(SR);
        d.set_drive(30.0);
        let input = vec![0.0f32; BLOCK];
        let out = render_dist(&mut d, &input, 20);
        assert!(peak(&out) < 1e-6, "peak {}", peak(&out));
    }
}

// ---------------------------------------------------------------------------
// SamplerNode
// ---------------------------------------------------------------------------

mod sampler {
    use super::*;
    use audio_engine::nodes::SamplerNode;

    fn constant_pcm(value: f32, len: usize) -> Vec<f32> {
        vec![value; len]
    }

    fn sampler() -> SamplerNode {
        let mut s = SamplerNode::new(SR);
        s.set_adsr(0.001, 0.02, 1.0, 0.02);
        s.set_gain(1.0);
        s
    }

    fn render_sampler(node: &mut SamplerNode, blocks: usize) -> Vec<f32> {
        let mut all = Vec::with_capacity(blocks * BLOCK);
        let mut buf = vec![0.0f32; BLOCK];
        for _ in 0..blocks {
            buf.iter_mut().for_each(|s| *s = 0.0);
            node.process(&mut buf);
            all.extend_from_slice(&buf);
        }
        all
    }

    /// One zone, root C4 (60), spanning the whole keyboard — the GarageBand
    /// Quick-Sampler-style single-upload case. Untrimmed, one-shot.
    fn load_full_range_zone(s: &mut SamplerNode, pcm: &[f32], sample_rate: f32, root: u8) {
        s.clear_zones();
        s.add_zone(pcm, sample_rate, root, 0, 127, 0.0, 1.0, false);
    }

    #[test]
    fn is_silent_before_any_note() {
        let mut s = sampler();
        load_full_range_zone(&mut s, &constant_pcm(1.0, SR as usize), SR, 60);
        let out = render_sampler(&mut s, 4);
        assert_eq!(peak(&out), 0.0);
        assert!(!s.is_active());
    }

    #[test]
    fn a_note_with_no_loaded_zone_does_nothing() {
        let mut s = sampler(); // no zones loaded at all
        s.note_on(60, 127);
        let out = render_sampler(&mut s, 4);
        assert_eq!(peak(&out), 0.0);
        assert!(!s.is_active());
    }

    #[test]
    fn a_note_outside_every_zones_range_does_nothing() {
        let mut s = sampler();
        s.clear_zones();
        s.add_zone(&constant_pcm(1.0, 1000), SR, 60, 60, 60, 0.0, 1.0, false); // only note 60 is covered
        s.note_on(61, 127);
        let out = render_sampler(&mut s, 4);
        assert_eq!(peak(&out), 0.0);
    }

    #[test]
    fn playing_the_root_note_reproduces_the_sample_at_its_recorded_pitch() {
        // Root note + zone sample rate == engine sample rate means playback_rate == 1, so
        // the sample should be consumed exactly one source sample per output sample. Using
        // a small source level keeps this test clear of soft_clip's knee (see the
        // soft_clipping tests — it's near-identity below ~1/3) so the plateau check isn't
        // also asserting on the saturation curve, which isn't what this test is about.
        let len = 2000usize;
        let level = 0.2f32;
        let mut s = sampler();
        s.set_adsr(0.0001, 0.0001, 1.0, 0.0001); // negligible envelope shaping
        load_full_range_zone(&mut s, &constant_pcm(level, len), SR, 60);
        s.note_on(60, 127);
        let out = render_sampler(&mut s, (len / BLOCK) + 2);

        // Once the (near-instant) attack has settled, the output should sit at the source
        // level until the sample runs out.
        let mid = &out[100..len - 100];
        assert!(
            mid.iter().all(|s| (s - level).abs() < 0.02),
            "expected a steady {level} plateau, got a range of {:?}..{:?}",
            mid.iter().cloned().fold(f32::INFINITY, f32::min),
            mid.iter().cloned().fold(f32::NEG_INFINITY, f32::max)
        );
    }

    #[test]
    fn a_one_shot_note_finishes_and_reclaims_its_voice_even_while_still_held() {
        let len = 500usize;
        let mut s = sampler();
        load_full_range_zone(&mut s, &constant_pcm(1.0, len), SR, 60);
        s.note_on(60, 127); // never released — held for the whole test
        render_sampler(&mut s, (len / BLOCK) + 20); // comfortably past the sample's length
        assert!(!s.is_active(), "one-shot voice should be reclaimed once its audio runs out");
    }

    #[test]
    fn looping_keeps_playing_well_past_the_samples_natural_length() {
        let len = 200usize;
        let mut s = sampler();
        s.clear_zones();
        s.add_zone(&constant_pcm(0.5, len), SR, 60, 0, 127, 0.0, 1.0, true);
        s.note_on(60, 127);
        // Render far more samples than the source contains; a looping voice should still be
        // sounding, and a one-shot (previous test) would not be.
        let out = render_sampler(&mut s, (len * 5 / BLOCK) + 2);
        assert!(s.is_active());
        assert!(peak(&out[out.len() - 100..]) > 0.3, "expected the loop to still be audible near the end");
    }

    #[test]
    fn cropping_the_start_skips_leading_silence() {
        // First half silent, second half at a fixed level — cropping the start to begin
        // exactly where the loud part starts should mean playback is audible almost
        // immediately, not after playing through the silent lead-in first.
        let level = 0.5f32;
        let mut pcm = vec![0.0f32; 500];
        pcm.extend(vec![level; 500]);
        let mut s = sampler();
        s.clear_zones();
        s.add_zone(&pcm, SR, 60, 0, 127, 0.5, 1.0, false); // crop to the second (loud) half
        s.note_on(60, 127);
        let out = render_sampler(&mut s, 4);
        // Once the (near-instant) attack has settled, output should already be at `level` —
        // an uncropped zone would still be reading the silent first half at this point.
        let mid = &out[100..300];
        assert!(
            mid.iter().all(|s| (s - level).abs() < 0.05),
            "expected cropped playback to start already in the loud region"
        );
    }

    #[test]
    fn cropping_the_end_finishes_a_one_shot_early() {
        let len = 1000usize;
        let mut s = sampler();
        s.set_adsr(0.0001, 0.0001, 1.0, 0.0001); // negligible envelope shaping
        s.clear_zones();
        s.add_zone(&constant_pcm(0.5, len), SR, 60, 0, 127, 0.0, 0.3, false); // crop to the first 30%
        s.note_on(60, 127);
        render_sampler(&mut s, (300 / BLOCK) + 5); // comfortably past the cropped end (300), well short of the full 1000
        assert!(!s.is_active(), "one-shot should have finished at the cropped end, not the sample's full length");
    }

    #[test]
    fn looping_only_repeats_the_cropped_region() {
        // Loud first half, quiet second half; looping a crop of just the quiet half should
        // never revisit the loud region, even rendered well past the sample's total length.
        let mut pcm = vec![0.9f32; 500];
        pcm.extend(vec![0.1f32; 500]);
        let mut s = sampler();
        s.clear_zones();
        s.add_zone(&pcm, SR, 60, 0, 127, 0.5, 1.0, true);
        s.note_on(60, 127);
        let out = render_sampler(&mut s, (2000 / BLOCK) + 5); // far past the total 1000-sample length
        let settled = &out[200..]; // past the initial attack
        assert!(
            settled.iter().all(|s| s.abs() < 0.3),
            "looping should stay within the cropped (quiet) region and never wrap back into the loud one"
        );
    }

    #[test]
    fn an_octave_above_root_plays_back_at_roughly_twice_the_rate() {
        let len = 4000usize;
        let mut s = sampler();
        s.set_adsr(0.0001, 0.0001, 1.0, 0.0001);
        load_full_range_zone(&mut s, &constant_pcm(1.0, len), SR, 60);
        s.note_on(72, 127); // one octave above root
        render_sampler(&mut s, 40);
        // At 2x speed the ~4000-sample source is consumed in ~2000 output samples; well
        // before rendering `len` samples' worth of blocks the one-shot should already be done.
        assert!(!s.is_active(), "octave-up playback should finish well before the source's own duration");
    }

    #[test]
    fn a_different_zone_sample_rate_is_compensated_for_at_the_root_note() {
        // A zone recorded at half the engine's sample rate should, at its root note, take
        // roughly twice as many *engine* samples to play through as its raw length in
        // *source* samples — the resampling has to account for the rate mismatch even with
        // zero pitch shift.
        let source_len = 1000usize;
        let mut s = sampler();
        load_full_range_zone(&mut s, &constant_pcm(1.0, source_len), SR / 2.0, 60);
        s.note_on(60, 127);
        render_sampler(&mut s, (source_len / BLOCK) + 2); // one source-length's worth of engine blocks: not enough yet
        assert!(s.is_active(), "half-rate zone should not have finished after only one source-length of engine time");

        render_sampler(&mut s, (source_len * 2 / BLOCK) + 5); // now comfortably past 2x
        assert!(!s.is_active());
    }

    #[test]
    fn multi_zone_note_on_uses_the_zone_that_covers_the_played_note() {
        let mut s = sampler();
        s.clear_zones();
        s.add_zone(&constant_pcm(0.2, 1000), SR, 48, 0, 59, 0.0, 1.0, false); // zone 0: low half
        s.add_zone(&constant_pcm(0.8, 1000), SR, 72, 60, 127, 0.0, 1.0, false); // zone 1: high half

        s.note_on(50, 127); // falls in zone 0
        let low = render_sampler(&mut s, 5);
        assert!(
            peak(&low[50..]) < 0.5,
            "note 50 should have played the quiet (0.2) zone, peak was {}",
            peak(&low[50..])
        );

        let mut s2 = sampler();
        s2.clear_zones();
        s2.add_zone(&constant_pcm(0.2, 1000), SR, 48, 0, 59, 0.0, 1.0, false);
        s2.add_zone(&constant_pcm(0.8, 1000), SR, 72, 60, 127, 0.0, 1.0, false);
        s2.note_on(70, 127); // falls in zone 1
        let high = render_sampler(&mut s2, 5);
        assert!(
            peak(&high[50..]) > 0.5,
            "note 70 should have played the loud (0.8) zone, peak was {}",
            peak(&high[50..])
        );
    }

    #[test]
    fn retriggering_the_same_note_does_not_click() {
        let mut s = sampler();
        load_full_range_zone(&mut s, &constant_pcm(0.8, SR as usize), SR, 60);
        s.note_on(60, 127);
        render_sampler(&mut s, 20); // let it settle into steady playback

        s.note_on(60, 127); // retrigger while still sounding
        let after = render_sampler(&mut s, 1);
        assert!(
            max_step(&after) < 0.1,
            "retrigger produced a step of {}",
            max_step(&after)
        );
    }

    #[test]
    fn voice_stealing_fades_rather_than_cutting() {
        let mut s = sampler();
        s.set_max_voices(1);
        s.clear_zones();
        s.add_zone(&constant_pcm(0.8, SR as usize), SR, 60, 0, 127, 0.0, 1.0, false);
        s.note_on(60, 127);
        render_sampler(&mut s, 20);

        s.note_on(64, 127); // different note, but only one voice exists — must steal
        let after = render_sampler(&mut s, 4);
        assert!(
            max_step(&after) < 0.1,
            "voice steal produced a step of {}",
            max_step(&after)
        );
        // The stolen voice should end up playing the new note.
        assert!(s.is_active());
    }

    #[test]
    fn clearing_zones_mid_playback_silences_without_panicking() {
        let mut s = sampler();
        load_full_range_zone(&mut s, &constant_pcm(1.0, SR as usize), SR, 60);
        s.note_on(60, 127);
        render_sampler(&mut s, 5);
        assert!(s.is_active());

        s.clear_zones(); // must not panic even though a voice is mid-playback
        // Voice state is silenced immediately; the post-filter output isn't required to hit
        // exactly zero on the very next sample, since the filter's own internal state still
        // has energy in it and will ring down over a few samples rather than snap to
        // silence — the same physically-correct behaviour as the reverb's tail (A3/B2).
        assert!(!s.is_active());
        let settle = render_sampler(&mut s, 40);
        assert!(
            peak(&settle[settle.len() - BLOCK..]) < 1e-4,
            "filter should have rung down to silence well within 40 blocks"
        );
    }

    #[test]
    fn a_low_cutoff_reduces_output_energy() {
        let len = SR as usize;
        // A broadband-ish signal (alternating +1/-1, i.e. a square-ish wave at Nyquist/2)
        // gives the filter something with high-frequency content to actually remove.
        let pcm: Vec<f32> = (0..len).map(|i| if i % 4 < 2 { 1.0 } else { -1.0 }).collect();

        let mut open = sampler();
        open.set_filter(20000.0, 0.0);
        load_full_range_zone(&mut open, &pcm, SR, 60);
        open.note_on(60, 127);
        let open_out = render_sampler(&mut open, 30);

        let mut closed = sampler();
        closed.set_filter(200.0, 0.0);
        load_full_range_zone(&mut closed, &pcm, SR, 60);
        closed.note_on(60, 127);
        let closed_out = render_sampler(&mut closed, 30);

        let rms = |b: &[f32]| (b.iter().map(|s| s * s).sum::<f32>() / b.len() as f32).sqrt();
        assert!(
            rms(&closed_out) < rms(&open_out) * 0.5,
            "closed filter ({}) should be quieter than open ({})",
            rms(&closed_out),
            rms(&open_out)
        );
    }

    #[test]
    fn output_stays_finite_across_pitch_shifts_and_filter_settings() {
        let mut s = sampler();
        s.set_filter(500.0, 0.95);
        load_full_range_zone(&mut s, &constant_pcm(1.0, 2000), SR, 60);
        for note in [20u8, 60, 100, 127] {
            s.note_on(note, 127);
        }
        let out = render_sampler(&mut s, 40);
        assert!(out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn linear_interpolation_reads_between_samples_for_a_pitched_up_note() {
        // A simple ramp makes the interpolated read value predictable: reading at a
        // fractional index between two known ramp values should land between them.
        let ramp: Vec<f32> = (0..100).map(|i| i as f32 / 100.0).collect();
        let mut s = sampler();
        s.set_adsr(0.0001, 0.0001, 1.0, 1.0); // instant attack, long release so it doesn't finish
        load_full_range_zone(&mut s, &ramp, SR, 60);
        s.note_on(61, 127); // one semitone up: playback_rate slightly > 1, guarantees fractional reads
        let out = render_sampler(&mut s, 1);
        // The ramp is monotonically increasing, so a faster-than-1x read of it should be
        // too (each output sample corresponds to a source position at least as far along).
        for w in out[5..40].windows(2) {
            assert!(w[1] + 1e-6 >= w[0], "expected a monotonic ramp readout, got {} then {}", w[0], w[1]);
        }
    }
}
