// Small functions of time. Every pose in the film is computed from the second it belongs to, never from the frame before.
export const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
export const mix = (a, b, x) => a + (b - a) * x;
export const ramp = (t, from, to) => clamp((t - from) / (to - from));
export const smooth = (x) => x * x * (3 - 2 * x);
export const slowFastSlow = (x) => (x < 0.5 ? 8 * x ** 4 : 1 - (2 - 2 * x) ** 4 / 2);
export const settle = (x) => 1 - (1 - x) ** 3;

// The same number for the same n, between 0 and 1.
export const chance = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

// A jump that begins at `from`: crouch, flight, landing.
export function hop(t, from, height, flight = 0.44) {
  const crouch = 0.15;
  const x = t - from;
  if (x <= 0) return { y: 0, squash: 0 };
  if (x < crouch) return { y: 0, squash: 0.17 * Math.sin((x / crouch) * Math.PI * 0.75) };
  const air = (x - crouch) / flight;
  if (air < 1) return { y: 4 * height * air * (1 - air), squash: 0.12 * Math.exp(-air * 14) - 0.1 * Math.abs(1 - 2 * air) ** 1.5 };
  const after = x - crouch - flight;
  return { y: 0, squash: 0.2 * Math.exp(-after * 8) * Math.cos(after * 21 - 0.9) };
}

export const sum = (...moves) => moves.reduce((all, { y, squash }) => ({ y: all.y + y, squash: all.squash + squash }), { y: 0, squash: 0 });
