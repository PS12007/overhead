// Generative sound: a slow golden drone, a bell when a satellite gains sight of you,
// and a low tone for spy satellites. Web Audio only, nothing downloaded.
let ctx = null, master = null, drone = null;

function bell(freq, when, gain = 0.18, decay = 2.8) {
  // two-operator FM bell
  const car = ctx.createOscillator(), mod = ctx.createOscillator();
  const modGain = ctx.createGain(), amp = ctx.createGain();
  car.frequency.value = freq;
  mod.frequency.value = freq * 3.5;
  modGain.gain.setValueAtTime(freq * 2.2, when);
  modGain.gain.exponentialRampToValueAtTime(1, when + decay);
  amp.gain.setValueAtTime(0.0001, when);
  amp.gain.exponentialRampToValueAtTime(gain, when + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, when + decay);
  mod.connect(modGain).connect(car.frequency);
  car.connect(amp).connect(master);
  car.start(when); mod.start(when);
  car.stop(when + decay + 0.1); mod.stop(when + decay + 0.1);
}

function startDrone() {
  const out = ctx.createGain();
  out.gain.value = 0;
  out.gain.linearRampToValueAtTime(0.06, ctx.currentTime + 4);
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass"; lp.frequency.value = 520; lp.Q.value = 6;
  const lfo = ctx.createOscillator(), lfoGain = ctx.createGain();
  lfo.frequency.value = 0.05; lfoGain.gain.value = 260;
  lfo.connect(lfoGain).connect(lp.frequency);
  const oscs = [55, 82.4, 110.3, 164.8].map((f, k) => {
    const o = ctx.createOscillator();
    o.type = k % 2 ? "sawtooth" : "triangle";
    o.frequency.value = f;
    o.detune.value = (k - 1.5) * 7;
    const g = ctx.createGain(); g.gain.value = k % 2 ? 0.12 : 0.3;
    o.connect(g).connect(lp);
    o.start();
    return o;
  });
  lp.connect(out).connect(master);
  lfo.start();
  drone = { out, oscs, lfo };
}

export const sound = {
  on: false,
  toggle() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = 0.9;
      const comp = ctx.createDynamicsCompressor();
      master.connect(comp).connect(ctx.destination);
      startDrone();
    }
    this.on = !this.on;
    if (this.on) ctx.resume(); else ctx.suspend();
    return this.on;
  },
  /** a satellite just gained sight of you */
  gained(kind) {
    if (!this.on || !ctx) return;
    const t = ctx.currentTime + 0.02;
    if (kind === "spy") { bell(98, t, 0.22, 4.5); bell(146.8, t + 0.12, 0.12, 4); return; }
    const scale = [523.3, 587.3, 659.3, 784, 880, 1046.5]; // C major pentatonic, golden & bright
    bell(scale[Math.floor(Math.random() * scale.length)], t, 0.1, 2.6);
  },
};
