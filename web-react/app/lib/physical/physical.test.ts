import { describe, expect, it } from "vitest";
import { gainToDb, midiToHz } from "./dsp/math";
import type { EngineEvent, InstrumentId } from "./messages";
import { StringLoop } from "./models/StringLoop";
import {
  bandpass,
  measurePitch,
  measureT60,
  momentaryLoudness,
  signalStats,
  windowRms,
} from "./offline/analysis";
import {
  decaySweep,
  engineRenderer,
  lifecycleCheck,
  loudness,
  notesInRange,
  onsetCheck,
  stabilitySweep,
  tuningSweep,
} from "./offline/diagnostics";
import { renderEngine } from "./offline/renderEngine";
import { PATCHES } from "./patches";
import { piano } from "./patches/piano";
import type { Patch } from "./patches/types";

const RATES = [44100, 48000];

const failures = (
  rows: { pass: boolean; subject: string; measured: string }[],
) =>
  rows
    .filter((row) => !row.pass)
    .map((row) => `${row.subject}: ${row.measured}`);

describe("StringLoop", () => {
  it.each(RATES)(
    "tunes within ±3 ¢ and decays at the set T60 (%i Hz)",
    (fs) => {
      for (const note of [28, 40, 60, 84, 100]) {
        const f0 = midiToHz(note);
        const loop = new StringLoop(fs, 20);
        loop.tune(f0, 2, 0.3, note < 60 ? 4 : 0, -0.4);
        const out = new Float32Array(3 * fs);
        for (let i = 0; i < out.length; i++)
          out[i] = loop.tick(i < 20 ? Math.sin(i) : 0);
        expect(Math.abs(measurePitch(out, fs, f0).cents)).toBeLessThan(3);
        // T60 is specified for the fundamental; upper partials decay faster.
        const t60 = measureT60(bandpass(out, fs, f0), fs);
        expect(t60 / 2).toBeGreaterThan(0.75);
        expect(t60 / 2).toBeLessThan(1.25);
      }
    },
  );
});

describe("StringLoop partials", () => {
  it("predict where a stiff string's partials ring and how long", () => {
    const fs = 48000;
    const f0 = midiToHz(40);
    const loop = new StringLoop(fs, 20);
    loop.tune(f0, 2, 0.3, 8, -0.7);
    const partials = loop.partials(12);
    const out = new Float32Array(2 * fs);
    for (let i = 0; i < out.length; i++)
      out[i] = loop.tick(i < 20 ? Math.sin(i) : 0);
    expect(partials[0].t60 / 2).toBeCloseTo(1, 2);
    // Stiffness stretches the upper partials sharp, and they die sooner.
    expect(1200 * Math.log2(partials[7].hz / (8 * f0))).toBeGreaterThan(2);
    expect(partials[11].t60).toBeLessThan(partials[0].t60);
    for (const { hz } of partials)
      expect(
        Math.abs(measurePitch(out, fs, hz, 0, 0.05, 0.6).cents),
      ).toBeLessThan(0.5);
  });
});

describe("Engine", () => {
  it("starts events on the scheduled sample", async () => {
    for (const fs of RATES)
      expect((await onsetCheck(engineRenderer, fs)).pass).toBe(true);
  });

  it("frees every voice and puts the reverb to sleep", async () => {
    expect(failures(await lifecycleCheck(engineRenderer, 48000))).toEqual([]);
  });

  it("re-strikes a held note in the same voice and releases it by count", () => {
    const events: EngineEvent[] = [
      { type: "noteOn", instrument: "piano", note: 60, velocity: 0.8, time: 0 },
      {
        type: "noteOn",
        instrument: "piano",
        note: 60,
        velocity: 0.8,
        time: 0.1,
      },
      { type: "noteOff", instrument: "piano", note: 60, time: 0.2 },
    ];
    const { engine } = renderEngine(events, {
      sampleRate: 48000,
      duration: 0.3,
    });
    expect(engine.instrument("piano")?.activeVoices()).toBe(1);
  });

  it("carries a chord's voices to the next chord in Glide mode Chords", () => {
    const on = (time: number) => (note: number) =>
      ({
        type: "noteOn",
        instrument: "oscillator",
        note,
        velocity: 0.8,
        time,
      }) as const;
    const off = (time: number) => (note: number) =>
      ({ type: "noteOff", instrument: "oscillator", note, time }) as const;
    // Let go and struck at the same moment, as a take plays them.
    const events: EngineEvent[] = [
      ...[60, 64, 67].map(on(0)),
      ...[60, 64, 67].map(off(0.5)),
      ...[62, 65, 69].map(on(0.5)),
    ];
    const voices = (mode: number) =>
      renderEngine(events, {
        sampleRate: 48000,
        duration: 0.55,
        overrides: { oscillator: { "exciter.glideMode": mode } },
      })
        .engine.instrument("oscillator")
        ?.activeVoices();
    expect(voices(0)).toBe(6);
    expect(voices(1)).toBe(3);
  });

  it("slides a note let go into the next in Glide mode Chords", () => {
    const events: EngineEvent[] = [
      {
        type: "noteOn",
        instrument: "oscillator",
        note: 60,
        velocity: 0.8,
        time: 0,
      },
      { type: "noteOff", instrument: "oscillator", note: 60, time: 0.5 },
      {
        type: "noteOn",
        instrument: "oscillator",
        note: 67,
        velocity: 0.8,
        time: 0.5,
      },
    ];
    // Mid-glide, 30 ms into a 200 ms slide, the pitch is still well under G.
    const cents = (mode: number) => {
      const { left } = renderEngine(events, {
        sampleRate: 48000,
        duration: 0.6,
        overrides: {
          oscillator: { "exciter.glideMode": mode, "exciter.glide": 0.2 },
        },
      });
      return measurePitch(
        left.subarray(24000),
        48000,
        midiToHz(67),
        0,
        0.02,
        0.04,
      ).cents;
    };
    expect(Math.abs(cents(0))).toBeLessThan(5);
    expect(cents(1)).toBeLessThan(-100);
  });

  it("slides a guitar string to the next note in Glide mode Chords", () => {
    // D3 on the D string's 2nd fret, then E3 on its 4th, let go and struck
    // at once: Off re-frets and plucks, Chords slides the ringing string.
    const events: EngineEvent[] = [
      {
        type: "noteOn",
        instrument: "guitar",
        note: 52,
        velocity: 0.8,
        time: 0,
      },
      { type: "noteOff", instrument: "guitar", note: 52, time: 0.5 },
      {
        type: "noteOn",
        instrument: "guitar",
        note: 54,
        velocity: 0.8,
        time: 0.5,
      },
    ];
    const cents = (mode: number) => {
      const { left } = renderEngine(events, {
        sampleRate: 48000,
        duration: 0.6,
        overrides: {
          guitar: { "resonator.glideMode": mode, "resonator.portamento": 0.2 },
        },
      });
      return measurePitch(
        left.subarray(24000),
        48000,
        midiToHz(54),
        0,
        0.02,
        0.05,
      ).cents;
    };
    expect(Math.abs(cents(0))).toBeLessThan(10);
    expect(cents(2)).toBeLessThan(-60);
  });

  it("slides a held sitar note to the next in Glide mode Legato", () => {
    const events: EngineEvent[] = [
      { type: "noteOn", instrument: "sitar", note: 62, velocity: 0.8, time: 0 },
      {
        type: "noteOn",
        instrument: "sitar",
        note: 64,
        velocity: 0.8,
        time: 0.5,
      },
    ];
    const run = (mode: number) =>
      renderEngine(events, {
        sampleRate: 48000,
        duration: 1.2,
        overrides: {
          sitar: { "resonator.glideMode": mode, "resonator.portamento": 0.05 },
        },
      });
    // One string carries on to the new note, which ends up in tune.
    const legato = run(1);
    expect(legato.engine.instrument("sitar")?.activeVoices()).toBe(1);
    expect(
      Math.abs(
        measurePitch(
          legato.left.subarray(24000),
          48000,
          midiToHz(64),
          0,
          0.3,
          0.6,
        ).cents,
      ),
    ).toBeLessThan(10);
    expect(run(0).engine.instrument("sitar")?.activeVoices()).toBe(2);
  });

  it("holds a piano note let go until the next under the legato pedal", () => {
    // C4 let go at 0.5 s: damped at once without the pedal, ringing on with
    // it, and damped once E5 is struck at 0.6 s.
    const level = (pedal: number, next: boolean) => {
      const events: EngineEvent[] = [
        {
          type: "noteOn",
          instrument: "piano",
          note: 60,
          velocity: 0.8,
          time: 0,
        },
        { type: "noteOff", instrument: "piano", note: 60, time: 0.5 },
      ];
      if (next)
        events.push({
          type: "noteOn",
          instrument: "piano",
          note: 76,
          velocity: 0.8,
          time: 0.6,
        });
      const { left } = renderEngine(events, {
        sampleRate: 48000,
        duration: 1.1,
        overrides: { piano: { "envelope.pedal": pedal } },
      });
      const band = bandpass(left, 48000, midiToHz(60));
      return windowRms(band, 48000, 0, 0.95, 1.05);
    };
    const ringing = level(1, false);
    expect(ringing).toBeGreaterThan(10 * level(0, false));
    expect(ringing).toBeGreaterThan(10 * level(1, true));
  });

  it("spreads a guitar chord across strings", () => {
    const chord = [52, 56, 59, 64];
    const events: EngineEvent[] = chord.map((note) => ({
      type: "noteOn",
      instrument: "guitar",
      note,
      velocity: 0.8,
      time: 0,
    }));
    const { engine } = renderEngine(events, {
      sampleRate: 48000,
      duration: 0.2,
    });
    expect(engine.instrument("guitar")?.activeVoices()).toBe(chord.length);
  });

  it("plays only the root of a chord burst on a monophonic wind", () => {
    const events: EngineEvent[] = [60, 64, 67].map((note) => ({
      type: "noteOn",
      instrument: "flute",
      note: note + 12,
      velocity: 0.8,
      time: 0,
    }));
    const { left } = renderEngine(events, {
      sampleRate: 48000,
      duration: 2,
      overrides: {
        flute: { "vibrato.level": 0, "vibrato.pitch": 0, "space.send": 0 },
      },
    });
    expect(
      Math.abs(measurePitch(left, 48000, midiToHz(72)).cents),
    ).toBeLessThan(10);
  });

  it("chokes the open hat with the closed hat", () => {
    const open: EngineEvent = {
      type: "hit",
      kit: "drums",
      piece: "openHat",
      velocity: 1,
      time: 0,
    };
    const closed: EngineEvent = {
      type: "hit",
      kit: "drums",
      piece: "closedHat",
      velocity: 0.01,
      time: 0.1,
    };
    const tail = (events: EngineEvent[]) => {
      const { left } = renderEngine(events, {
        sampleRate: 48000,
        duration: 0.6,
        overrides: {
          drums: { "space.send": 0 },
          master: { "reverb.return": 0 },
        },
      });
      return signalStats(left.subarray(Math.round(0.3 * 48000)), 48000).peak;
    };
    expect(tail([open, closed])).toBeLessThan(tail([open]) * 0.1);
  });
});

describe("instruments", () => {
  const strings: InstrumentId[] = [
    "piano",
    "guitar",
    "bass",
    "uprightBass",
    "sitar",
    "ukulele",
    "banjo",
  ];
  const others: InstrumentId[] = [
    "violin",
    "saxophone",
    "clarinet",
    "trombone",
    "flute",
    "harmonium",
    "harmonica",
    "xylophone",
    "steelPan",
    "kalimba",
    "oscillator",
  ];

  it.each(RATES)("stay in tune across their ranges (%i Hz)", async (fs) => {
    for (const id of strings) {
      expect(
        failures(
          await tuningSweep(engineRenderer, id, fs, notesInRange(id, 5)),
        ),
      ).toEqual([]);
    }
    for (const id of others) {
      expect(
        failures(
          await tuningSweep(engineRenderer, id, fs, notesInRange(id, 3), 10),
        ),
      ).toEqual([]);
    }
  });

  it("decay at their tabled T60", async () => {
    expect(
      failures(
        await decaySweep(engineRenderer, "piano", 48000, [21, 48, 72, 96, 108]),
      ),
    ).toEqual([]);
    expect(
      failures(await decaySweep(engineRenderer, "guitar", 48000, [40, 64, 84])),
    ).toEqual([]);
  });

  it("speak cleanly at every velocity without NaN or DC", async () => {
    for (const id of [...strings, ...others]) {
      expect(
        failures(
          await stabilitySweep(engineRenderer, id, 48000, notesInRange(id, 12)),
        ),
      ).toEqual([]);
    }
  });

  it("play mezzo-forte C4 at −14 LUFS momentary", async () => {
    for (const id of [...strings, ...others]) {
      expect((await loudness(engineRenderer, id, 48000)).pass).toBe(true);
    }
  });

  it("play every oscillator wave in tune at −14 LUFS momentary", () => {
    for (let wave = 0; wave < 4; wave++) {
      const { left, right } = renderEngine(
        [
          {
            type: "noteOn",
            instrument: "oscillator",
            note: 60,
            velocity: 0.7,
            time: 0,
          },
        ],
        {
          sampleRate: 48000,
          duration: 1.2,
          overrides: {
            oscillator: { "exciter.wave": wave, "space.send": 0 },
            master: { "reverb.return": 0, "master.volume": 1 },
          },
        },
      );
      expect(
        Math.abs(measurePitch(left, 48000, midiToHz(60)).cents),
      ).toBeLessThan(1);
      expect(Math.abs(momentaryLoudness(left, right, 48000) + 14)).toBeLessThan(
        1,
      );
    }
  });

  it("cancel a matching second oscillator at 180° phase", () => {
    const { left } = renderEngine(
      [
        {
          type: "noteOn",
          instrument: "oscillator",
          note: 60,
          velocity: 0.7,
          time: 0,
        },
      ],
      {
        sampleRate: 48000,
        duration: 0.5,
        overrides: {
          oscillator: {
            "exciter.wave": 0,
            "exciter.wave2": 1,
            "exciter.level2": 1,
            "exciter.phase": 180,
            "space.send": 0,
          },
          master: { "reverb.return": 0, "master.volume": 1 },
        },
      },
    );
    const db = gainToDb(windowRms(left, 48000, 0, 0.1, 0.4));
    expect(db).toBeLessThan(-60);
  });
});

describe("modules", () => {
  const melodic = PATCHES.filter((patch) => patch.family !== "drums");
  const ids = (patch: Patch, section: string) =>
    patch.params.filter((spec) => spec.section === section).map(({ id }) => id);

  it("give every instrument the same filter, LFO and output params", () => {
    for (const section of ["filter", "vibrato"]) {
      const expected = ids(piano, section);
      for (const patch of melodic) {
        expect(ids(patch, section), `${patch.id} ${section}`).toEqual(expected);
      }
    }
    for (const patch of PATCHES) {
      expect(ids(patch, "output"), patch.id).toEqual(
        expect.arrayContaining(["output.level", "space.send"]),
      );
    }
  });

  const play = (
    instrument: InstrumentId,
    overrides: Record<string, number>,
    duration = 2,
  ) =>
    renderEngine(
      [{ type: "noteOn", instrument, note: 69, velocity: 0.7, time: 0 }],
      {
        sampleRate: 48000,
        duration,
        overrides: {
          [instrument]: { "space.send": 0, ...overrides },
          master: { "reverb.return": 0 },
        },
      },
    ).left;

  it("bend the oscillator's own pitch with the LFO", () => {
    // A square LFO at 0.5 Hz holds the pitch up for a second, then down.
    const left = play("oscillator", {
      "vibrato.rate": 0.5,
      "vibrato.shape": 2,
      "vibrato.pitch": 50,
    });
    const up = measurePitch(left, 48000, 440, 0, 0.2, 0.8).cents;
    const down = measurePitch(left, 48000, 440, 0, 1.2, 1.8).cents;
    expect(Math.abs(up - 50)).toBeLessThan(3);
    expect(Math.abs(down + 50)).toBeLessThan(3);
  });

  it("bend a model's output through the swept delay", () => {
    // A triangle sweeps the delay at a steady speed each half cycle: flat
    // while it lengthens, sharp while it shortens.
    const left = play("harmonium", {
      "vibrato.rate": 0.5,
      "vibrato.shape": 1,
      "vibrato.pitch": 50,
      "vibrato.level": 0,
    });
    const flat = measurePitch(left, 48000, 440, 0, 0.2, 0.8).cents;
    const sharp = measurePitch(left, 48000, 440, 0, 1.2, 1.8).cents;
    expect(sharp - flat).toBeGreaterThan(40);
  });

  it("open the filter with its envelope on every instrument", () => {
    for (const patch of melodic) {
      const id = patch.id as InstrumentId;
      const shut = {
        "filter.cutoff": 300,
        "vibrato.level": 0,
        "vibrato.pitch": 0,
      };
      const closed = play(id, shut, 0.3);
      const opened = play(id, { ...shut, "filter.envAmount": 4 }, 0.3);
      expect(
        windowRms(opened, 48000, 0, 0, 0.3) /
          windowRms(closed, 48000, 0, 0, 0.3),
        patch.id,
      ).toBeGreaterThan(1.2);
    }
  });
});
