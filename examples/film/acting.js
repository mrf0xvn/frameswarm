// How the browsers move: the pose of browser i at second t, for Browser.pose(). Everything follows from t alone.
import { chance, clamp, hop, mix, ramp, smooth, sum } from './motion.js';
import { FLIGHT, LEAD } from './wall.js';

// 1 between two moments, with soft edges.
const during = (t, from, to, edge = 0.2) => smooth(ramp(t, from, from + edge)) - smooth(ramp(t, to, to + edge));

const blink = (t, i) => {
  const every = 2.4 + 1.5 * chance(i + 5);
  const x = (t + 1.7 * chance(i + 9) + 0.6) % every;
  return x < 0.14 ? Math.abs(1 - x / 0.07) : 1;
};

const RESTING = [0.84, 0.16, 0.14]; // the hands: beside the window, close enough not to touch the neighbour's
const RAISED = [0.8, 1.42, 0.14];
const toRaised = (x) => RESTING.map((rest, k) => mix(rest, RAISED[k], x));

export function director(T, run, places) {
  // When the cards of each browser land on the wall.
  const times = places.map((_, i) => run.at.filter((_, frame) => Number(run.by[frame]) === i).map((at) => at / 100 - LEAD + FLIGHT));
  const [first, last] = [times.map((all) => Math.min(...all)), times.map((all) => Math.max(...all))];

  return function act(t, i) {
    const x = places[i];
    // The third one is sleepy, the sixth is grumpy.
    const face = { open: blink(t, i) * (i === 2 ? 0.62 : 1), mouth: i === 5 ? 'flat' : 'smile', brow: i === 5 ? 0.8 : 0 };
    const pose = { x, turn: x * -0.02, lean: 0, face };
    // They breathe, but not while the camera is right in front of a screen: it has to know where the screen is.
    const breath = 0.011 * (1 - during(t, 9, 25, 0.5));
    const moves = [{ y: 0, squash: breath * Math.sin(t * 2.6 + i * 1.3) }];
    let hands = () => RESTING;
    let feet = [];
    // The two in the middle make room for the page that falls between them.
    pose.x += [-0.08, -0.2, -0.4, 0.4, 0.2, 0.08][i] * during(t, T.page.falls + 0.1, T.page.splits + 0.3, 0.4);
    // Both eyes and mouth turn to something at the side `towards` and `up`, by `amount`.
    const look = (towards, up, amount) => (face.look = [clamp((towards - x) * 0.13, -0.8, 0.8) * amount, -up * amount]);

    if (t < T.page.splits) {
      // A wave runs through the row, then something falls from above.
      const turn = T.wave + i * 0.156;
      const up = during(t, turn + 0.05, turn + 0.75, 0.3);
      const surprise = during(t, T.page.falls - 0.1, T.page.splits - 0.3, 0.2);
      const landed = smooth(ramp(t, T.page.lands - 0.1, T.page.lands + 0.15));
      moves.push(hop(t, turn, 0.36), hop(t, T.page.lands + Math.abs(i - 2.5) * 0.05, 0.16, 0.26));
      hands = () => toRaised(up);
      look(0, 0.9 * (1 - landed), surprise);
      if (up > 0.4) face.happy = 1;
      if (surprise > 0.5) Object.assign(face, { mouth: 'oh', wide: surprise * landed });
      pose.turn -= x * 0.06 * surprise * landed;
    } else if (t < T.dives[0][1]) {
      const gulp = T.page.enters + 0.17 + i * 0.078;
      const busy = ramp(t, T.works, T.works + 0.3) * (1 - ramp(t, 9, 9.5));
      const beat = t * 15 + i * 1.1;
      moves.push(hop(t, gulp + 0.2, 0.1, 0.2), { y: 0, squash: busy * 0.035 * Math.sin(beat) });
      look(x, 0.9, during(t, T.page.splits + 0.1, gulp + 0.1));
      if (t > T.page.splits + 0.2) face.mouth = 'open';
      if (t > gulp + 0.25) face.loading = (t - gulp) * 9;
      hands = (side) => [0.84 + 0.05 * busy, 0.16 + busy * (0.22 + 0.16 * Math.sin(beat + (side > 0 ? Math.PI : 0))), 0.14 + 0.04 * busy];
      pose.lean = busy * 0.025 * Math.sin(beat / 2);
      pose.turn *= 1 - smooth(ramp(t, 9, 9.5)); // the camera wants to look at the screen straight
    } else if (t < T.start) {
      // Behind their screens they have no face. It comes back when the screens go off.
      const awake = ramp(t, 25.3, 25.42);
      const up = smooth(ramp(t, 25.4, 25.55));
      if (t < 25) pose.turn = 0;
      if (awake < 1) Object.assign(face, { off: !awake, open: awake, mouth: 'none', brow: 0 });
      else if (up > 0.5) face.mouth = 'oh';
      look(0, 0.7, up);
      moves.push(hop(t, T.stands + 0.02 * i, 0.2, 0.28));
    } else if (t < T.done) {
      // The recording: first the browser loads the page, then it throws its frames onto the wall.
      const now = t - T.start;
      const works = ramp(now, first[i] - 0.6, first[i] - 0.45) * (1 - ramp(now, last[i] - 0.45, last[i] - 0.3));
      const beat = now * 26 + i * 1.7;
      look(0, 0.7, 1);
      const loading = ramp(now, 0.1, 0.3) * (1 - ramp(now, first[i] - 0.75, first[i] - 0.5));
      if (now < 0.12) Object.assign(face, { open: 0.1, mouth: 'flat' });
      else if (now < first[i] - 0.55) face.loading = now * 9 + i;
      else if (works > 0) Object.assign(face, { open: 1, mouth: 'open', brow: 0 });
      moves.push({ y: works * 0.05 * Math.max(0, Math.sin(beat)), squash: works * 0.07 * Math.sin(beat + 1.4) });
      // While they load, they tap a foot and swing their arms, and just before the first frame they crouch.
      const tap = now * 10 + i * 2.3;
      const crouch = smooth(ramp(now, first[i] - 1.1, first[i] - 0.6)) * (1 - ramp(now, first[i] - 0.55, first[i] - 0.4));
      moves.push({ y: 0, squash: 0.09 * crouch });
      pose.lean = 0.022 * loading * Math.sin(tap / 2);
      const foot = i % 2;
      feet = [-1, 1].map((side, k) =>
        k === foot ? [side * 0.36, 0.03 * loading * Math.max(0, Math.sin(tap)), 0, -0.35 * loading * Math.max(0, Math.sin(tap))] : undefined,
      );
      hands = (side) => {
        const swing = 0.07 * loading * Math.sin(tap / 2 + (side > 0 ? Math.PI : 0));
        return [0.84, mix(0.16 + swing, 0.5 + 0.2 * Math.sin(beat / 2 + (side > 0 ? Math.PI : 0)), works), mix(0.14 + swing, 0.34, works)];
      };
    } else {
      const cheer = during(t, T.done + 0.05, T.done + 1.5);
      const greet = T.greet + i * 0.1;
      const wave = smooth(ramp(t, greet, greet + 0.3));
      const watch = during(t, T.word - 0.1, T.greet - 0.3);
      moves.push(hop(t, T.done + 0.02 + 0.05 * chance(i), 0.5), hop(t, T.done + 0.74 + 0.08 * chance(i + 3), 0.38), hop(t, greet, 0.34));
      hands = (side) => {
        const [aside, height, forward] = toRaised(side > 0 ? Math.max(cheer, wave) : cheer);
        return [aside + (side > 0 ? 0.1 * wave * Math.sin(t * 11 + i) : 0), height, forward];
      };
      look(0, 0.8, watch);
      if (cheer > 0.4 || wave > 0.4) Object.assign(face, { happy: 1, mouth: 'open' });
      else if (watch > 0.5) face.mouth = 'oh';
    }

    pose.hands = [-1, 1].map((side) => {
      const [aside, height, forward] = hands(side);
      return [side * aside, height, forward];
    });
    return { ...pose, feet, ...sum(...moves) };
  };
}
