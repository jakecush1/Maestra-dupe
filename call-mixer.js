// AudioWorklet: joins the two sides of a call into one signal. The same file as in the Mac
// app, where "the Mac's sound" comes from macOS; here it is the tab or screen that was shared.
//
//   input 0   the microphone (your voice); left unconnected for "Mac audio"
//   input 1   the sound this Mac is playing (everyone else on the call)
//   output    both together, mono, which goes on to audio-processor.js
//
// When a call comes out of the Mac's speakers, the microphone hears the other people too,
// a moment late. Added to the original, each of their words would carry an echo, which the
// speech model reads badly. So while the Mac is playing sound, and for a moment after, the
// microphone is turned down.
//
// With headphones there is no echo, and turning the microphone down would only lose your
// own words whenever you speak while the Mac is making sound. The mixer can tell the two
// apart: when the Mac is plainly playing and the microphone hears nothing at all, the
// microphone cannot be hearing the Mac. From such a moment on the microphone is left alone.
// Until there has been one, and again if they stop coming, it is turned down, which is the
// safe side to be wrong on.

const PLAYING = 0.01; // loudness (RMS) from which the Mac counts as playing something
const HOLD = 0.35; // seconds the microphone stays down afterwards: the echo arrives late and rings on
const DUCKED = 0.1; // how far down the microphone goes
const FALL = 0.004; // seconds for the microphone to go down
const RISE = 0.06; // and to come back up

const LOUD = 0.03; // Mac loudness that a microphone hearing it could not miss
const FAINT = 0.003; // microphone loudness below which it is hearing nothing
const LINGER = 0.25; // seconds the microphone's loudest moment is remembered: an echo trails the Mac and has gaps
const PROOF = 0.6; // seconds of loud Mac and silent microphone that show there is no echo
const TRUST = 15; // seconds of loud Mac and busy microphone for which that stays believed

const REPORT = 0.1; // seconds between loudness reports to the page

class CallMixer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.gain = 1; // what the microphone is multiplied by right now
    this.hold = 0; // samples left before the microphone may come back up
    this.fall = 1 - Math.exp(-1 / (FALL * sampleRate));
    this.rise = 1 - Math.exp(-1 / (RISE * sampleRate));

    this.voice = new Float32Array(128); // the microphone, mono, for the block in hand
    this.recent = new Float32Array(Math.ceil((LINGER * sampleRate) / 128)); // its loudness over the last blocks
    this.next = 0;
    this.silent = 0; // seconds the microphone has heard nothing while the Mac was loud
    this.trust = 0; // seconds left of believing there is no echo

    this.micPeak = 0;
    this.macPeak = 0;
    this.sinceReport = 0;
  }

  process(inputs, outputs) {
    const [mic, mac] = inputs; // an input nothing is connected to has no channels
    const out = outputs[0][0];
    const length = out.length;
    if (this.voice.length !== length) this.voice = new Float32Array(length);
    const voice = this.voice;

    let energy = 0;
    for (let i = 0; i < length; i++) {
      let sample = 0;
      for (let c = 0; c < mic.length; c++) sample += mic[c][i];
      if (mic.length > 1) sample /= mic.length;
      voice[i] = sample;
      energy += sample * sample;
    }
    const micLevel = Math.sqrt(energy / length);

    // The Mac's sound goes through as it is.
    energy = 0;
    for (let i = 0; i < length; i++) {
      let sample = 0;
      for (let c = 0; c < mac.length; c++) sample += mac[c][i];
      if (mac.length > 1) sample /= mac.length;
      out[i] = sample;
      energy += sample * sample;
    }
    const macLevel = Math.sqrt(energy / length);

    // Is the microphone hearing the Mac? Only a loud Mac can answer that.
    this.recent[this.next] = micLevel;
    this.next = (this.next + 1) % this.recent.length;
    if (macLevel > LOUD) {
      let heard = 0;
      for (const level of this.recent) if (level > heard) heard = level;
      const seconds = length / sampleRate;
      if (heard < FAINT) {
        this.silent += seconds;
        if (this.silent >= PROOF) this.trust = TRUST;
      } else {
        this.silent = 0;
        this.trust = Math.max(0, this.trust - seconds);
      }
    }

    if (macLevel > PLAYING) this.hold = HOLD * sampleRate;
    else this.hold = Math.max(0, this.hold - length);
    const target = this.hold > 0 && this.trust === 0 ? DUCKED : 1;
    const speed = target < this.gain ? this.fall : this.rise;

    // The microphone is added on top.
    for (let i = 0; i < length; i++) {
      this.gain += (target - this.gain) * speed;
      out[i] = Math.max(-1, Math.min(1, out[i] + voice[i] * this.gain));
    }

    // Tell the page how loud each side is, so it can notice when the Mac's sound never arrives.
    this.micPeak = Math.max(this.micPeak, micLevel);
    this.macPeak = Math.max(this.macPeak, macLevel);
    this.sinceReport += length;
    if (this.sinceReport >= REPORT * sampleRate) {
      this.port.postMessage({ mic: this.micPeak, mac: this.macPeak });
      this.micPeak = 0;
      this.macPeak = 0;
      this.sinceReport = 0;
    }
    return true;
  }
}

registerProcessor('call-mixer', CallMixer);
