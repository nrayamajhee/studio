//! The oscillator model: one or two plain waveforms per voice, for the modules
//! and the master ADSR to shape.

use crate::dsp::adsr::Adsr;
use crate::dsp::generators::Oscillator;
use crate::dsp::math::{fold_note, js_round, midi_to_hz, pan_gains};
use crate::engine::bus::Bus;
use crate::engine::modules::{LfoRouting, ModuleSettings};
use crate::engine::voice::{ACTIVE, STOLEN, Voice, VoiceCore, allocate, chord_source, legato_note};
use crate::patches::OscillatorPatch;

/// The oscillators take the vibrato's pitch themselves; its level goes to the
/// voice's output as tremolo.
pub const ROUTING: LfoRouting = LfoRouting {
  pitch_output: false,
  level_output: true,
  free: false,
  fade_in: None,
};

/// One note: its two oscillators, their levels and the gate.
struct OscillatorVoice {
  core: VoiceCore,
  oscillator: Oscillator,
  osc2: Oscillator,
  /// Opens at full while the key is down; decay and sustain come from the
  /// track ADSR.
  gate: Adsr,
  level: f64,
  level2: f64,
}

impl Voice for OscillatorVoice {
  fn core(&self) -> &VoiceCore {
    &self.core
  }
  fn core_mut(&mut self) -> &mut VoiceCore {
    &mut self.core
  }
  fn reset(&mut self) {
    self.oscillator.reset();
    self.osc2.reset();
    self.gate.reset();
    self.core.chain.clear();
  }
}

impl OscillatorVoice {
  /// Renders the frames `start..end`: both oscillators, bent by the vibrato,
  /// summed through the gate into the chain.
  fn render(
    &mut self,
    start: usize,
    end: usize,
    left: &mut [f32],
    right: &mut [f32],
    mods: &ModuleSettings,
  ) {
    self.core.chain.begin(mods);
    let pitch = mods.pitch;
    let vibrato = mods.lfo_on();
    for i in start..end {
      // The vibrato bends both oscillators; level and filter are the output's.
      let bend = if vibrato {
        1. + pitch * self.core.chain.modulate()
      } else {
        1.
      };
      let x = self.level * (self.oscillator.process(bend) + self.level2 * self.osc2.process(bend));
      let gain = self.gate.process();
      self.core.chain.emit(x, gain, i, left, right, mods);
    }
    self.core.end_block(end - start);
  }
}

/// One or two polyphonic oscillators (sine, triangle, square or saw) summed
/// through the filter and a gate: a plain source for the modules and the
/// track ADSR to shape.
pub struct OscillatorModel {
  patch: &'static OscillatorPatch,
  voices: Vec<OscillatorVoice>,
  by_note: [i32; 128],
  /// Glide mode Chords: a note carries on the nearest voice of the chord
  /// before it.
  chords: bool,
}

impl OscillatorModel {
  /// The model for `patch` at `fs`, with two voices to spare over its polyphony
  /// for steals to fade.
  pub fn new(patch: &'static OscillatorPatch, fs: f64, mods: &ModuleSettings) -> Self {
    Self {
      patch,
      voices: (0..patch.polyphony + 2)
        .map(|_| OscillatorVoice {
          core: VoiceCore::new(fs, mods),
          oscillator: Oscillator::new(fs),
          osc2: Oscillator::new(fs),
          gate: Adsr::new(fs),
          level: 0.,
          level2: 0.,
        })
        .collect(),
      by_note: [-1; 128],
      chords: false,
    }
  }

  /// Every voice's shared core, for the instrument to retarget.
  pub fn voices_mut(&mut self) -> impl Iterator<Item = &mut VoiceCore> {
    self.voices.iter_mut().map(|voice| &mut voice.core)
  }

  /// Reads the waves, the second oscillator's level and phase, the gate's
  /// attack and release, and the glide from the params, into every voice.
  pub fn read_params(&mut self, bus: &Bus) {
    let p = &bus.params;
    let wave = js_round(p.get("exciter.wave")) as i32;
    let wave2 = js_round(p.get("exciter.wave2")) as i32;
    let level2 = if wave2 > 0 {
      p.get("exciter.level2")
    } else {
      0.
    };
    let phase = p.get("exciter.phase") / 360.;
    let attack = p.get("envelope.attack");
    let release = p.get("envelope.release");
    let glide = 1. - (-3. / (p.get("exciter.glide") * bus.fs)).exp();
    self.chords = js_round(p.get("exciter.glideMode")) as i32 == 1;
    for voice in &mut self.voices {
      voice.oscillator.wave = wave;
      voice.oscillator.glide = glide;
      voice.osc2.wave = (wave2 - 1).max(0);
      voice.osc2.glide = glide;
      voice.osc2.phase_offset = phase;
      voice.level2 = level2;
      voice.gate.set(attack, 0., 1., release, true);
    }
  }

  /// How many voices are sounding.
  pub fn active_voices(&self) -> usize {
    self.voices.iter().filter(|voice| voice.core.busy()).count()
  }

  /// Plays `note` (folded into the patch's range): again if it's still
  /// sounding, else on a free voice, gliding from the note it follows when
  /// played legato.
  pub fn note_on(&mut self, bus: &Bus, note: i32, velocity: f64) {
    let n = fold_note(note, self.patch.base.range.0, self.patch.base.range.1);
    let existing = self.by_note[n as usize];
    if existing >= 0 {
      let voice = &mut self.voices[existing as usize];
      if voice.core.busy() && voice.core.state != STOLEN {
        voice.core.holds += 1;
        voice.core.state = ACTIVE;
        voice.core.struck = bus.clock;
        Self::gate_on(voice, velocity);
        return;
      }
    }
    if self.chords
      && let Some(source) = chord_source(&self.voices, n, bus.clock, bus.fs, |_| true)
    {
      let old = self.voices[source].core.note;
      if old >= 0 && self.by_note[old as usize] == source as i32 {
        self.by_note[old as usize] = -1;
      }
      self.by_note[n as usize] = source as i32;
      let voice = &mut self.voices[source];
      voice.core.carry(n, bus.clock, &bus.mods);
      voice.oscillator.glide_to(midi_to_hz(n as f64));
      voice.osc2.glide_to(midi_to_hz(n as f64));
      Self::gate_on(voice, velocity);
      return;
    }
    let from = legato_note(&self.voices, bus.clock, bus.fs);
    let (idle, forgotten) = allocate(&mut self.voices, self.patch.polyphony);
    if let Some(note) = forgotten
      && note >= 0
      && self.by_note[note as usize] >= 0
    {
      self.by_note[note as usize] = -1;
    }
    let Some(idle) = idle else {
      return;
    };
    self.by_note[n as usize] = idle as i32;
    let voice = &mut self.voices[idle];
    voice.reset();
    voice.core.begin(n, bus.clock);
    voice.core.chain.onset(n, bus.clock, &bus.mods);
    let hz = midi_to_hz(n as f64);
    let start = if from >= 0 {
      midi_to_hz(from as f64)
    } else {
      hz
    };
    voice.oscillator.set_frequency(hz, start);
    voice.osc2.set_frequency(hz, start);
    pan_gains(self.patch.base.pan.center, &mut voice.core.chain.gains);
    Self::gate_on(voice, velocity);
  }

  /// Closes the gate on `note` once every press of it is let go.
  pub fn note_off(&mut self, bus: &Bus, note: i32) {
    let n = fold_note(note, self.patch.base.range.0, self.patch.base.range.1);
    let index = self.by_note[n as usize];
    if index < 0 {
      return;
    }
    let voice = &mut self.voices[index as usize];
    if voice.core.holds == 0 {
      return;
    }
    voice.core.holds -= 1;
    if voice.core.holds > 0 {
      return;
    }
    Self::gate_off(voice, bus.clock);
  }

  /// Closes every gate.
  pub fn all_notes_off(&mut self, bus: &Bus) {
    for voice in &mut self.voices {
      if voice.core.busy() && voice.core.state != STOLEN {
        voice.core.holds = 0;
        Self::gate_off(voice, bus.clock);
      }
    }
  }

  /// Frees every voice at once.
  pub fn panic(&mut self) {
    for voice in &mut self.voices {
      voice.free();
    }
    self.by_note = [-1; 128];
  }

  /// Renders the sounding voices into the bus for the frames `start..end`.
  pub fn render(&mut self, bus: &mut Bus, start: usize, end: usize) {
    for voice in &mut self.voices {
      if voice.core.busy() {
        voice.render(start, end, &mut bus.left, &mut bus.right, &bus.mods);
      }
    }
  }

  /// Frees the voices that fell silent, forgetting their notes.
  pub fn free_finished(&mut self) {
    for (i, voice) in self.voices.iter_mut().enumerate() {
      if voice.core.busy() && voice.core.finished() {
        let note = voice.core.note;
        if note >= 0 && self.by_note[note as usize] == i as i32 {
          self.by_note[note as usize] = -1;
        }
        voice.free();
      }
    }
  }

  /// Opens the voice's gate (and the master ADSR) at `velocity`.
  fn gate_on(voice: &mut OscillatorVoice, velocity: f64) {
    voice.level = velocity;
    voice.gate.note_on();
    voice.core.chain.shape.note_on();
  }

  /// Closes the voice's gate (and the master ADSR), releasing it.
  fn gate_off(voice: &mut OscillatorVoice, clock: f64) {
    voice.core.release(clock);
    voice.gate.note_off();
    voice.core.chain.shape.note_off();
  }
}
