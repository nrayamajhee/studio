import { INITIAL_LEVEL_STEP } from "../../providers/OutputProvider";
import {
  DEVICE_PRESETS,
  KNOB_STEPS,
  findPreset,
  presetValues,
  type DevicePreset,
  type DeviceSound,
} from "./deviceEngine";
import { DRUM_BEATS, beatPattern } from "./drumBeats";
import { patternTake } from "./drumPattern";
import { INITIAL_MODULES } from "./modules";
import { METERS, type Take, type Timing } from "./noteRecorder";
import { DEFAULT_PLAY_STYLE, type PlayStyleId } from "./playStyles";
import { PROGRESSIONS, progressionTake } from "./progressions";
import type { Tape } from "./sessionStore";
import { makeTrack, type TrackSource } from "./tracks";

// Starter 1, the song a first visit opens on and the one the Make a song
// guide builds, at 96 BPM: the Suspended progression (Isus4 I Isus2 I) with D
// as home in a folk strum on the oscillator's plain sine, three times round;
// the New jack swing beat from the third bar to a bar past the end; and over
// the middle round, once, the same strum with a square under the sine.
const TIMING: Timing = { bpm: 96, meter: METERS[2], perBeat: 0 };
// D above middle C, the key the guide has you press for the home note.
const HOME = 62;
// How many times the progression goes round.
const ROUNDS = 3;
// How many bars the beat waits before it comes in, and plays on after the
// chords end.
const DRUMS_IN = 2;
const DRUMS_OUT = 1;
// The second oscillator's Synth settings: a square at 10% level under the
// sine, 216° behind it.
const SINE_AND_SQUARE = {
  "exciter.wave2": 3,
  "exciter.level2": 0.1,
  "exciter.phase": 216,
};

// A preset's sound as the Device plays it at first: its own values at the
// synth's starting level, the ADSR, LFO and FX off (makeTrack adds those).
const soundOf = (
  preset: DevicePreset,
  edits: Readonly<Record<string, number>> = {},
): DeviceSound => ({
  target: preset.target,
  octave: preset.octave,
  overrides: {
    [preset.target]: { ...presetValues(preset), ...edits },
    master: { "master.volume": INITIAL_LEVEL_STEP / (KNOB_STEPS - 1) },
  },
});

// A take kept as a track on `preset`, coloured as the `count`th, at the top
// of the timeline.
const kept = (
  count: number,
  preset: DevicePreset,
  take: Take,
  sound: DeviceSound,
  timing: Timing,
  source: TrackSource = "roll",
) =>
  makeTrack(
    count,
    preset.name,
    take,
    preset.id,
    sound,
    INITIAL_MODULES,
    timing,
    source,
  );

const progression = (id: string) =>
  PROGRESSIONS.find((candidate) => candidate.id === id) ?? PROGRESSIONS[0];

// A progression on `home` in a play style, a chord to each bar of eighths.
const played = (id: string, home: number, timing: Timing, style: PlayStyleId) =>
  progressionTake(progression(id), home, timing, {
    ...DEFAULT_PLAY_STYLE,
    id: style,
    perBeat: 2,
  });

// The New jack swing beat as a track, at `timing`'s tempo with its swing.
function beatTrack(count: number, timing: Timing) {
  const newJackSwing =
    DRUM_BEATS.find((beat) => beat.id === "newJackSwing") ?? DRUM_BEATS[0];
  const pattern = beatPattern(newJackSwing);
  const kit =
    DEVICE_PRESETS.find(({ target }) => target === newJackSwing.kit) ??
    DEVICE_PRESETS[0];
  return {
    swing: newJackSwing.swing,
    bars: pattern.bars,
    track: kept(
      count,
      kit,
      patternTake(pattern, newJackSwing.kit, timing.meter, timing.bpm),
      soundOf(kit),
      { ...timing, perBeat: pattern.perBeat, swing: newJackSwing.swing },
      "drumGrid",
    ),
  };
}

function starterOne(): Tape {
  const beats = TIMING.meter.beats;
  const strum = played("suspended", HOME, TIMING, "folkStrum");
  const roundBars = progression("suspended").chords.length;
  const oscillator = findPreset("oscillator");
  const beat = beatTrack(1, TIMING);
  const songBars = ROUNDS * roundBars;

  return {
    id: "tape-starter-1",
    name: "Starter 1",
    bpm: TIMING.bpm,
    meter: TIMING.meter,
    // The beat's, as loading it into the drum grid leaves it.
    swing: beat.swing,
    tracks: [
      {
        ...kept(0, oscillator, strum, soundOf(oscillator), TIMING),
        id: "starter-oscillator",
        repeats: ROUNDS,
      },
      {
        ...beat.track,
        id: "starter-drums",
        start: DRUMS_IN * beats,
        repeats: Math.ceil((songBars + DRUMS_OUT - DRUMS_IN) / beat.bars),
      },
      {
        // Saved after the beat, with its swing.
        ...kept(2, oscillator, strum, soundOf(oscillator, SINE_AND_SQUARE), {
          ...TIMING,
          swing: beat.swing,
        }),
        id: "starter-sine-and-square",
        start: roundBars * beats,
      },
    ],
  };
}

// The tape a first visit holds, Starter 1 open.
export const starterTapes = (): Tape[] => [starterOne()];
