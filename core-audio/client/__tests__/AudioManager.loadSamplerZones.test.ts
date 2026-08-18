import { describe, it, expect } from 'vitest';
import { MessageChannel } from 'worker_threads';
import { AudioManager } from '../audioManager';

/**
 * Regression test for a real bug found while building the Sampler node's waveform
 * thumbnail: `loadSamplerZones` transferred each zone's `pcm.buffer` directly to the
 * worklet. Transferring hands the buffer's ownership to the receiver and *detaches* it on
 * the sender's side — so the caller's own `Float32Array` (which the Sampler UI's React
 * state held a reference to, for the waveform display) silently became length 0 the
 * instant the message posted, with no error or warning anywhere.
 *
 * Uses Node's `worker_threads.MessageChannel` rather than a stub, because the bug is
 * specifically about *real* structured-clone transfer semantics — a fake postMessage that
 * just records its arguments would not have caught this; Node's MessageChannel implements
 * the same detachment behaviour as a browser (verified: transferring a Float32Array's
 * buffer through it zeroes the original's length, exactly like AudioWorkletNode.port does).
 */
describe('AudioManager.loadSamplerZones', () => {
    it('does not detach the caller\'s Float32Array', async () => {
        const manager = new AudioManager();
        const channel = new MessageChannel();
        // AudioWorkletNode.port and MessagePort both expose postMessage(data, transfer) —
        // enough surface for loadSamplerZones' own use of it.
        (manager as unknown as { audioWorklet: { port: MessagePort } }).audioWorklet = {
            port: channel.port1 as unknown as MessagePort,
        };

        const pcm = new Float32Array([0.1, 0.2, 0.3, 0.4]);
        manager.loadSamplerZones('node-1', [
            { pcm, sampleRate: 44100, rootMidi: 60, lowMidi: 0, highMidi: 127 },
        ]);

        // Give the transfer a tick to actually happen (postMessage is async even locally).
        await new Promise((r) => setTimeout(r, 20));

        expect(pcm.length).toBe(4);
        // Compare against a Float32Array-rounded expectation, not double-precision literals.
        expect(Array.from(pcm)).toEqual(Array.from(new Float32Array([0.1, 0.2, 0.3, 0.4])));

        channel.port1.close();
        channel.port2.close();
    });

    it('still delivers the PCM data to the worklet side', async () => {
        const manager = new AudioManager();
        const channel = new MessageChannel();
        (manager as unknown as { audioWorklet: { port: MessagePort } }).audioWorklet = {
            port: channel.port1 as unknown as MessagePort,
        };

        const received: unknown[] = [];
        channel.port2.on('message', (msg) => received.push(msg));

        const pcm = new Float32Array([1, 2, 3]);
        manager.loadSamplerZones('node-1', [
            { pcm, sampleRate: 48000, rootMidi: 69, lowMidi: 0, highMidi: 127 },
        ]);

        await new Promise((r) => setTimeout(r, 20));

        expect(received).toHaveLength(1);
        const msg = received[0] as { type: string; nodeId: string; zones: Array<{ pcm: Float32Array }> };
        expect(msg.type).toBe('loadSamplerZones');
        expect(msg.nodeId).toBe('node-1');
        expect(Array.from(msg.zones[0].pcm)).toEqual([1, 2, 3]);

        channel.port1.close();
        channel.port2.close();
    });
});
