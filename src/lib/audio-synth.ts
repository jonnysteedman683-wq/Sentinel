/**
 * Ambient Audio Synthesizer
 * Generates generative neural drone and resonant chord textures based on cognitive anomaly and convergence.
 */

class AmbientSynth {
  private ctx: AudioContext | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private isRunning: boolean = false;

  private initContext() {
    if (this.ctx) return;
    const AudioCtxClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxClass) return;
    this.ctx = new AudioCtxClass();
  }

  public start() {
    if (this.isRunning) return;
    try {
      this.initContext();
      if (!this.ctx) return;

      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }

      const now = this.ctx.currentTime;
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(0.001, now);
      this.masterGain.gain.exponentialRampToValueAtTime(0.12, now + 2);
      this.masterGain.connect(this.ctx.destination);

      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = 'lowpass';
      this.filter.frequency.setValueAtTime(240, now);
      this.filter.Q.setValueAtTime(2.5, now);
      this.filter.connect(this.masterGain);

      // Sub-harmonic fundamental oscillator (110Hz - A2)
      this.osc1 = this.ctx.createOscillator();
      this.osc1.type = 'sine';
      this.osc1.frequency.setValueAtTime(110, now);
      this.osc1.connect(this.filter);
      this.osc1.start();

      // Detuned harmonic oscillator (164.81Hz - E3)
      this.osc2 = this.ctx.createOscillator();
      this.osc2.type = 'triangle';
      this.osc2.frequency.setValueAtTime(164.81, now);
      this.osc2.connect(this.filter);
      this.osc2.start();

      this.isRunning = true;
    } catch (err) {
      console.warn('[AmbientSynth] Failed to start audio context:', err);
    }
  }

  public stop() {
    if (!this.isRunning || !this.ctx || !this.masterGain) return;
    try {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);

      setTimeout(() => {
        try {
          this.osc1?.stop();
          this.osc1?.disconnect();
          this.osc2?.stop();
          this.osc2?.disconnect();
          this.filter?.disconnect();
          this.masterGain?.disconnect();
        } catch {
          // ignore disconnect errors
        }
        this.osc1 = null;
        this.osc2 = null;
        this.filter = null;
        this.masterGain = null;
        this.isRunning = false;
      }, 1300);
    } catch {
      this.isRunning = false;
    }
  }

  public modulate(anomalyScore: number, convergence: number) {
    if (!this.isRunning || !this.ctx || !this.filter || !this.osc2) return;
    try {
      const now = this.ctx.currentTime;
      // Anomaly raises cutoff frequency and harmonic resonance
      const targetCutoff = Math.min(1800, Math.max(160, 200 + anomalyScore * 800));
      this.filter.frequency.setTargetAtTime(targetCutoff, now, 0.5);

      // Convergence tunes detune ratio closer to perfect interval
      const detuneCents = (1.0 - Math.min(1, Math.max(0, convergence))) * 35;
      this.osc2.detune.setTargetAtTime(detuneCents, now, 0.4);
    } catch {
      // ignore parameter modulation glitches
    }
  }
}

export const ambientSynth = new AmbientSynth();
export default ambientSynth;
