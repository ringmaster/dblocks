import { describe, expect, it } from 'vitest';
import { clampValue, defineArguments, echoMessages, parseParameters } from './scad.js';

describe('parseParameters', () => {
  it('reads whole-number ranges, as in Grid.scad', () => {
    const source = 'Height = 3;//[1:20]\nWidth = 4;//[1:20]\n\nmakeLoops();\n';
    expect(parseParameters(source)).toEqual([
      { name: 'Height', type: 'number', value: 3, min: 1, max: 20, step: 1, description: null, group: null },
      { name: 'Width', type: 'number', value: 4, min: 1, max: 20, step: 1, description: null, group: null }
    ]);
  });

  it('reads a step, a plain number and a description', () => {
    const source = ['// Room beside each bar, in mm', 'Gap = 0.4; // [0:0.1:2]', 'Scale = 1.5;', 'Count = 2;'].join('\n');
    expect(parseParameters(source)).toEqual([
      { name: 'Gap', type: 'number', value: 0.4, min: 0, max: 2, step: 0.1, description: 'Room beside each bar, in mm', group: null },
      { name: 'Scale', type: 'number', value: 1.5, min: null, max: null, step: null, description: null, group: null },
      { name: 'Count', type: 'number', value: 2, min: null, max: null, step: 1, description: null, group: null }
    ]);
  });

  it('stops at the first module or function', () => {
    const source = 'A = 1;\nmodule thing() {\n  B = 2;\n}\nC = 3;\n';
    expect(parseParameters(source).map((parameter) => parameter.name)).toEqual(['A']);
  });

  it('skips assignments that are not numbers, and ranges it cannot read', () => {
    const source = 'Name = "grid";\nSizes = [1, 2];\nStyle = 1; // [1, 2, 3]\n';
    expect(parseParameters(source)).toEqual([{ name: 'Style', type: 'number', value: 1, min: null, max: null, step: 1, description: null, group: null }]);
  });
});

describe('parseParameters with true/false and hidden values', () => {
  it('reads a true/false parameter and its description', () => {
    const source = '// Pockets for magnet balls\nMagnets = false;\nShow = true;\n';
    expect(parseParameters(source)).toEqual([
      { name: 'Magnets', type: 'boolean', value: false, min: null, max: null, step: null, description: 'Pockets for magnet balls', group: null },
      { name: 'Show', type: 'boolean', value: true, min: null, max: null, step: null, description: null, group: null }
    ]);
  });

  it('puts parameters after a group line in that group', () => {
    const source = 'Width = 4;//[1:20]\n\n/* [Magnet holes] */\n// Ball size\nBall = 3;\n';
    expect(parseParameters(source).map(({ name, group, description }) => [name, group, description])).toEqual([
      ['Width', null, null],
      ['Ball', 'Magnet holes', 'Ball size']
    ]);
  });

  it('stops at the Hidden section', () => {
    const source = 'Width = 4;//[1:20]\n\n/* [Hidden] */\nSquare = 35;\n';
    expect(parseParameters(source).map((parameter) => parameter.name)).toEqual(['Width']);
  });
});

describe('clampValue', () => {
  const whole = { name: 'Width', type: 'number', value: 4, min: 1, max: 20, step: 1 };

  it('keeps a value inside the range', () => {
    expect(clampValue(whole, '25')).toBe(20);
    expect(clampValue(whole, '0')).toBe(1);
    expect(clampValue(whole, '7')).toBe(7);
  });

  it('rounds to the step', () => {
    expect(clampValue(whole, '2.6')).toBe(3);
    expect(clampValue({ name: 'Gap', value: 0.4, min: 0, max: 2, step: 0.1 }, '0.33')).toBe(0.3);
  });

  it('uses the default for empty or non-number input', () => {
    expect(clampValue(whole, '')).toBe(4);
    expect(clampValue(whole, 'abc')).toBe(4);
    expect(clampValue(whole, undefined)).toBe(4);
  });

  it('leaves a value without range or step as typed', () => {
    expect(clampValue({ name: 'Scale', value: 1, min: null, max: null, step: null }, '2.345')).toBe(2.345);
  });
});

describe('clampValue for true/false', () => {
  const magnets = { name: 'Magnets', type: 'boolean', value: false };

  it('reads checkbox states and text', () => {
    expect(clampValue(magnets, true)).toBe(true);
    expect(clampValue(magnets, 'true')).toBe(true);
    expect(clampValue(magnets, false)).toBe(false);
    expect(clampValue(magnets, 'no')).toBe(false);
  });

  it('uses the default when there is no value', () => {
    expect(clampValue({ ...magnets, value: true }, undefined)).toBe(true);
  });
});

describe('echoMessages', () => {
  it('returns the string messages from an OpenSCAD log', () => {
    const log = ['Compiling design', 'ECHO: "Push a ball down each hole."', 'ECHO: 4, 5', 'ECHO: "Say \\"hi\\""', 'Rendering done'].join('\n');
    expect(echoMessages(log)).toEqual(['Push a ball down each hole.', 'Say "hi"']);
  });
});

describe('defineArguments', () => {
  it('sets each parameter with -D', () => {
    const parameters = parseParameters('Height = 3;//[1:20]\nWidth = 4;//[1:20]\n');
    expect(defineArguments(parameters, { Height: 2, Width: 99 })).toEqual(['-D', 'Height=2', '-D', 'Width=20']);
  });

  it('sets a true/false parameter', () => {
    const parameters = parseParameters('Magnets = false;\n');
    expect(defineArguments(parameters, { Magnets: true })).toEqual(['-D', 'Magnets=true']);
  });
});
