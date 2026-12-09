import { describe, expect, it } from 'vitest';
import { expectedSeconds, formatTimeLeft, planProgress, secondsLeft, stepPlan } from './colorizeProgress.js';

describe('colorize progress', () => {
  it('leaves out the classic grid steps for a block without that version, and keeps the shares adding up to 1', () => {
    for (const hasClassic of [true, false]) {
      const plan = stepPlan(hasClassic);
      expect(plan.some((step) => step.key === 'classic')).toBe(hasClassic);
      expect(plan.reduce((sum, step) => sum + step.share, 0)).toBeCloseTo(1);
    }
  });

  it('turns a step and its progress into the progress of the whole job', () => {
    const plan = stepPlan(false);
    expect(planProgress(plan, 'download', 0).fraction).toBe(0);
    const halfway = planProgress(plan, 'analyze', 0.5);
    expect(halfway.label).toBe('Matching the model to its picture');
    expect(halfway.fraction).toBeCloseTo(plan[0].share + plan[1].share / 2);
    expect(planProgress(plan, 'files', 1).fraction).toBeCloseTo(1);
    expect(planProgress(plan, 'files', 7).fraction).toBeCloseTo(1);
    expect(() => planProgress(plan, 'classic', 0)).toThrow(/No step classic/);
  });

  it('guesses the time left from the triangle count, then from the time spent', () => {
    expect(secondsLeft(0, 0, 350000)).toBe(Math.round(expectedSeconds(350000)));
    expect(expectedSeconds(350000, true)).toBeGreaterThan(expectedSeconds(350000));
    expect(secondsLeft(0, 0, 350000, true)).toBe(Math.round(expectedSeconds(350000, true)));
    expect(secondsLeft(60000, 0.05, 350000)).toBe(1);
    expect(secondsLeft(10000, 0.5, 350000)).toBe(10);
    expect(secondsLeft(10000, 1, 350000)).toBe(0);
  });

  it('writes the time left in seconds or minutes', () => {
    expect(formatTimeLeft(1)).toBe('About 1 second left');
    expect(formatTimeLeft(45)).toBe('About 45 seconds left');
    expect(formatTimeLeft(150)).toBe('About 3 minutes left');
  });
});
