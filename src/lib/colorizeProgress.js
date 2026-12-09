// The progress of coloring a model on the page (see colorize.worker.js): the
// steps it takes, the share of the time each takes, and the time left.

// The steps, with the share of the time each takes, measured on MJ-177 in
// Chrome with the library on the local network (40 seconds in all). The classic
// steps are only for XL blocks.
export const STEPS = [
  { key: 'download', label: 'Downloading the model', share: 0.04 },
  { key: 'analyze', label: 'Matching the model to its picture', share: 0.42 },
  { key: 'filaments', label: 'Choosing filaments', share: 0.05 },
  { key: 'classic-download', label: 'Downloading the classic grid version', share: 0.04, classic: true },
  { key: 'classic', label: 'Coloring the classic grid version', share: 0.4, classic: true },
  { key: 'files', label: 'Making the colored models', share: 0.05 }
];

// The steps for a block with or without a classic grid version, with shares that add up to 1.
export function stepPlan(hasClassic) {
  const steps = STEPS.filter((step) => hasClassic || !step.classic);
  const total = steps.reduce((sum, step) => sum + step.share, 0);
  return steps.map((step) => ({ ...step, share: step.share / total }));
}

// The fraction of the whole job done when step `key` is `fraction` done.
// Returns { fraction, label }.
export function planProgress(plan, key, fraction) {
  let before = 0;
  for (const step of plan) {
    if (step.key === key) return { fraction: before + step.share * Math.min(1, Math.max(0, fraction)), label: step.label };
    before += step.share;
  }
  throw new Error(`No step ${key}.`);
}

// A first guess of how long a model takes, in seconds, from its triangle count
// and whether it has a classic grid version, which nearly doubles the work.
export function expectedSeconds(triangles, hasClassic = false) {
  return 4 + (triangles / 35000) * (hasClassic ? 1.7 : 1);
}

// The seconds left, from the time spent so far and the fraction done. Uses the
// first guess until a tenth of the work is done, since the first steps are the
// least even.
export function secondsLeft(elapsedMs, fraction, triangles, hasClassic = false) {
  if (fraction >= 1) return 0;
  if (fraction < 0.1) return Math.max(1, Math.round(expectedSeconds(triangles, hasClassic) - elapsedMs / 1000));
  return Math.max(1, Math.round(((elapsedMs / 1000) * (1 - fraction)) / fraction));
}

// "About 12 seconds left" or "About 2 minutes left".
export function formatTimeLeft(seconds) {
  if (seconds < 90) return `About ${seconds} second${seconds === 1 ? '' : 's'} left`;
  return `About ${Math.round(seconds / 60)} minutes left`;
}
