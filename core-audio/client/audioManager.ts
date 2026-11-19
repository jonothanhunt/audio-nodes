import { AudioNodeData } from './audio/types';
import { encodeWav } from './audio/WavEncoder';
import { GraphSync } from './audio/GraphSync';
import { Transport } from './audio/Transport';

/** Master mute/unmute ramp. Short enough to feel instant, long enough not to click. */
const MASTER_GAIN_TIME_CONSTANT_SEC = 0.015;

export class AudioManager {
    private audioContext: AudioContext | null = null;
    private audioWorklet: AudioWorkletNode | null = null;
    private isInitialized = false;
    private wasmReady = false;
    private sampleRate = 44100;
    private timebaseTimer: number | null = null;

    private graphSync = new GraphSync();
    private transport = new Transport();

    private recording: {
        startTime: number;
        onStop?: (blob: Blob, durationSec: number) => void;
        wav?: {
            enabled: boolean;
            pcmL: Float32Array[];
            pcmR: Float32Array[];
        };
    } | null = null;

    private modPreviewListeners: Set<(nodeId: string, data: Record<string, number | boolean>) => void> = new Set();
    private previewMuteDepth = 0;
    private userMuted = false;
    private masterGain: GainNode | null = null;

    async initializeAudio() {
        if (this.isInitialized) return true;

        try {
            const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            this.audioContext = new AudioContextClass();
            if (this.audioContext.state === "suspended") await this.audioContext.resume();

            this.sampleRate = this.audioContext.sampleRate;
            const v = Date.now();
            await this.audioContext.audioWorklet.addModule(`/worklets/audio-engine-processor.js?v=${v}`);

            const workletNode = new AudioWorkletNode(this.audioContext, "audio-engine-processor", {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [2],
            });

            this.graphSync.setWorklet(workletNode);
            this.transport.setWorklet(workletNode);

            workletNode.port.onmessage = (e: MessageEvent) => {
                const msg = e.data;
                if (!msg || typeof msg !== "object") return;

                // Transport handles beats, steps, arp
                this.transport.handleWorkletMessage(msg);

                switch (msg.type) {
                    case "ready":
                        this.wasmReady = true;
                        this.graphSync.flushGraphToWorklet();
                        try {
                            const perfNowMs = performance.now();
                            const audioCurrentTimeSec = this.audioContext ? this.audioContext.currentTime : 0;
                            workletNode.port.postMessage({ type: "timebase", perfNowMs, audioCurrentTimeSec });
                        } catch { }
                        break;
                    case "needBootstrap":
                        this.bootstrapWasmToWorklet();
                        break;
                    case "error":
                        console.error("[AudioWorklet]", msg.message);
                        break;
                    case 'modPreviewBatch': {
                        // One coalesced message for the whole graph, at ~30 Hz. Previously
                        // the worklet posted one message per modulated node per 128-sample
                        // block (~344/sec each) and each became a CustomEvent plus a React
                        // re-render on the thread that also has to service the audio port.
                        if (msg.nodes && typeof msg.nodes === 'object') {
                            for (const [nid, values] of Object.entries(msg.nodes)) {
                                if (!nid || !values || typeof values !== 'object') continue;
                                const clean: Record<string, number | boolean> = {};
                                for (const [k, v] of Object.entries(values)) {
                                    if (typeof v === 'number' && isFinite(v)) clean[k] = v;
                                    else if (typeof v === 'boolean') clean[k] = v;
                                }
                                this.publishModPreview(nid, clean);
                            }
                        }
                        break;
                    }
                }
            };

            try {
                workletNode.port.addEventListener('message', (e: MessageEvent) => {
                    const data = e.data;
                    if (!data || typeof data !== 'object') return;
                    if (data.type === 'captureBlock' && this.recording && this.recording.wav && this.recording.wav.enabled) {
                        const { left, right } = data;
                        if (left && right && left.length === right.length) {
                            this.recording.wav.pcmL.push(left);
                            this.recording.wav.pcmR.push(right);
                        }
                    }
                });
            } catch { }

            this.bootstrapWasmToWorklet();

            this.masterGain = this.audioContext.createGain();
            this.masterGain.gain.value = 1;
            workletNode.connect(this.masterGain);
            this.masterGain.connect(this.audioContext.destination);

            this.audioWorklet = workletNode;
            this.isInitialized = true;

            try {
                if (this.timebaseTimer != null) clearInterval(this.timebaseTimer);
                this.timebaseTimer = window.setInterval(() => {
                    if (!this.audioWorklet || !this.audioContext) return;
                    const perfNowMs = performance.now();
                    const audioCurrentTimeSec = this.audioContext.currentTime;
                    try { this.audioWorklet.port.postMessage({ type: "timebase", perfNowMs, audioCurrentTimeSec }); } catch { }
                }, 1000);
            } catch { }
            return true;
        } catch (error) {
            console.error("Failed to initialize audio:", error);
            return false;
        }
    }

    /**
     * Fan a batch of modulated values out to the UI.
     *
     * Still routed through a window event so existing subscribers keep working; the
     * expensive part (one message per node per audio block) is now solved upstream by
     * batching in the worklet. Replacing this with a per-node subscriber map is tracked as
     * D2 in docs/PLAN.md.
     */
    private publishModPreview(nodeId: string, values: Record<string, number | boolean>) {
        if (!Object.keys(values).length) return;

        // Keep a global synchronized cache of the latest mod value so newly mounted
        // components (like NumberParam) can establish their initial state.
        const win = window as unknown as { __MOD_PREVIEW_CACHE__?: Record<string, Record<string, number | boolean>> };
        win.__MOD_PREVIEW_CACHE__ = win.__MOD_PREVIEW_CACHE__ || {};
        win.__MOD_PREVIEW_CACHE__[nodeId] = { ...(win.__MOD_PREVIEW_CACHE__[nodeId] || {}), ...values };

        this.modPreviewListeners.forEach(cb => { try { cb(nodeId, values); } catch { } });
        try { window.dispatchEvent(new CustomEvent('audioNodesNodeRendered', { detail: { nodeId, data: values } })); } catch { }
    }

    stopAudio() {
        try {
            this.graphSync.clear();
            if (this.audioWorklet) {
                this.audioWorklet.disconnect();
                this.audioWorklet = null;
            }
            if (this.audioContext) {
                this.audioContext.close();
                this.audioContext = null;
            }
            if (this.timebaseTimer != null) {
                try { clearInterval(this.timebaseTimer); } catch { }
                this.timebaseTimer = null;
            }
        } finally {
            this.isInitialized = false;
            this.wasmReady = false;
            this.recording = null;
            this.graphSync.setWorklet(null);
            this.transport.setWorklet(null);
        }
    }

    isReady(): boolean { return this.wasmReady; }

    private async bootstrapWasmToWorklet() {
        if (!this.audioWorklet) return;
        try {
            const cacheBust = Date.now();
            const [glueRes, wasmRes] = await Promise.all([
                fetch(`/audio-engine-wasm/audio_engine.js?v=${cacheBust}`),
                fetch(`/audio-engine-wasm/audio_engine_bg.wasm?v=${cacheBust}`),
            ]);

            if (!glueRes.ok || !wasmRes.ok) {
                this.audioWorklet.port.postMessage({
                    type: "error", message: `WASM assets missing. Ensure public/audio-engine-wasm is present.`
                });
                return;
            }
            const glue = await glueRes.text();
            const wasm = await wasmRes.arrayBuffer();
            this.audioWorklet.port.postMessage({ type: "bootstrapWasm", glue, wasm });
        } catch (err) {
            console.error("Failed to bootstrap WASM into worklet:", err);
        }
    }

    // --- GraphSync API ---
    updateNode(nodeId: string, nodeData: AudioNodeData) { this.graphSync.updateNode(nodeId, nodeData); }
    removeNode(nodeId: string) { this.graphSync.removeNode(nodeId); }
    updateConnections(connections: { from: string; to: string; fromOutput: string; toInput: string; }[]) { this.graphSync.updateConnections(connections); }

    // --- Transport API ---
    setBpm(next: number) { this.transport.setBpm(next); }
    getBpm() { return this.transport.getBpm(); }
    syncAllNextBeat() { this.transport.syncAllNextBeat(); }
    onBeat(cb: (beat: number, bpm: number) => void) { return this.transport.onBeat(cb); }
    onSequencerStep(cb: (nodeId: string, stepIndex: number) => void) { return this.transport.onSequencerStep(cb); }
    onArpNote(cb: (nodeId: string, note: number) => void) { return this.transport.onArpNote(cb); }
    setSequencerRate(n: string, m: number) { this.transport.setSequencerRate(n, m); }
    setSequencerPlay(n: string, p: boolean) { this.transport.setSequencerPlay(n, p); }
    setArpPlay(n: string, p: boolean) { this.transport.setArpPlay(n, p); }
    setArpRate(n: string, m: number) { this.transport.setArpRate(n, m); }
    panic() { this.transport.panic(); }
    sendMIDI(s: string, e: Array<{ data: [number, number, number]; atFrame?: number; atTimeMs?: number }>) { this.transport.sendMIDI(s, e); }

    // --- Sampler API ---
    /**
     * Send decoded sample zones straight to the worklet. Bypasses GraphSync/updateNode
     * deliberately: that channel dedupes and diffs small per-block param payloads, and PCM
     * here can be multi-megabyte — sent once on load, not something to compare against a
     * previous snapshot.
     *
     * Sends a *copy* of each zone's PCM as the transferable, not `z.pcm.buffer` itself.
     * Transferring hands the buffer's ownership to the worklet and detaches it on this side
     * — the caller's `Float32Array` would silently become length 0 the instant this posts,
     * which broke the Sampler's waveform thumbnail (React state held the same array the UI
     * was reading from). One extra typed-array copy here is cheap and keeps the caller's
     * data intact; the alternative — not using Transferable at all — would cost the same
     * copy anyway inside postMessage's structured-clone algorithm, just without a name for
     * it.
     */
    loadSamplerZones(
        nodeId: string,
        zones: Array<{
            pcm: Float32Array; sampleRate: number; rootMidi: number; lowMidi: number; highMidi: number;
            startFrac?: number; endFrac?: number; loop?: boolean;
        }>,
    ) {
        if (!this.audioWorklet) return;
        try {
            const outgoing = zones.map((z) => ({ ...z, pcm: new Float32Array(z.pcm) }));
            const transfer = outgoing.map((z) => z.pcm.buffer);
            this.audioWorklet.port.postMessage({ type: "loadSamplerZones", nodeId, zones: outgoing }, transfer);
        } catch { }
    }

    // --- Recording API ---
    startRecording(onStop?: (blob: Blob, dur: number) => void): boolean {
        if (!this.audioContext || !this.audioWorklet) return false;
        if (this.recording && this.isRecording()) return false;
        // Note: no extra routing here. The worklet is already connected through masterGain,
        // and connecting it to the destination a second time (as this used to) summed the
        // output with itself for +6 dB *and* gave it a path that bypassed mute entirely.
        // Capture is taken from the worklet's `captureBlock` messages, not from the graph.
        this.recording = { startTime: performance.now(), onStop, wav: { enabled: true, pcmL: [], pcmR: [] } };
        try { this.audioWorklet.port.postMessage({ type: 'startCapture' }); } catch { }
        return true;
    }

    stopRecording(): boolean {
        if (!this.recording) return false;
        if (this.recording.wav && this.recording.wav.enabled) {
            try { this.audioWorklet?.port.postMessage({ type: 'stopCapture' }); } catch { }
            const { pcmL, pcmR } = this.recording.wav;
            if (!pcmL.length) return false;
            const totalSamples = pcmL.reduce((a, b) => a + b.length, 0);
            const interleaved = new Float32Array(totalSamples * 2);
            let offset = 0;
            for (let i = 0; i < pcmL.length; i++) {
                const L = pcmL[i]; const R = (pcmR[i] && pcmR[i].length === L.length) ? pcmR[i] : L;
                for (let j = 0; j < L.length; j++) {
                    interleaved[offset++] = L[j];
                    interleaved[offset++] = R[j];
                }
            }
            const wavBuffer = encodeWav(interleaved, 2, this.sampleRate);
            const blob = new Blob([wavBuffer], { type: 'audio/wav' });
            const dur = (performance.now() - this.recording.startTime) / 1000;
            if (this.recording.onStop) { try { this.recording.onStop(blob, dur); } catch { } }
            this.recording.wav.enabled = false;
            this.recording = null;
            return true;
        }
        return false;
    }
    isRecording(): boolean { return !!(this.recording && this.recording.wav && this.recording.wav.enabled); }

    // --- Preview mute API ---
    /**
     * Ramp the master gain rather than assigning `.value`.
     *
     * An AudioParam assignment takes effect immediately with no ramp, so muting was a
     * full-scale step to zero — an audible click every time the mute button or the
     * recording preview was used. `setTargetAtTime` is exponential, so it never quite
     * reaches the target; the follow-up `setValueAtTime` pins it exactly once the ramp is
     * perceptually done, which matters for mute (a residual -60 dB is still not silence).
     */
    private updateMasterGainVolume() {
        if (!this.masterGain || !this.audioContext) return;
        const target = (this.userMuted || this.previewMuteDepth > 0) ? 0 : 1;
        const gain = this.masterGain.gain;
        const now = this.audioContext.currentTime;
        try {
            gain.cancelScheduledValues(now);
            gain.setValueAtTime(gain.value, now);
            gain.setTargetAtTime(target, now, MASTER_GAIN_TIME_CONSTANT_SEC);
            gain.setValueAtTime(target, now + MASTER_GAIN_TIME_CONSTANT_SEC * 5);
        } catch {
            gain.value = target;
        }
    }
    async muteForPreview() { this.previewMuteDepth++; this.updateMasterGainVolume(); }
    async resumeFromPreview() { if (this.previewMuteDepth > 0) this.previewMuteDepth--; this.updateMasterGainVolume(); }
    setUserMuted(muted: boolean) { this.userMuted = !!muted; this.updateMasterGainVolume(); }
    isUserMuted() { return this.userMuted; }
}
