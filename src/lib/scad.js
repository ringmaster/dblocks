// Reads the parameters of an OpenSCAD script, in the format of the OpenSCAD
// Customizer, and turns chosen values into OpenSCAD command-line arguments.
// No DOM code here, so it can be tested on its own.
//
// A parameter is a top-level number or true/false assignment before the
// first module or function, and before a "/* [Hidden] */" line. A number
// can have a range comment:
//   Width = 4;//[1:20]        a whole number from 1 to 20
//   Gap = 0.4; //[0:0.1:2]    from 0 to 2 in steps of 0.1
//   Scale = 1;                any number
//   Magnets = false;          true or false
// The comment line just above an assignment, if any, is its description.
// A "/* [Name] */" line starts a group, as a Customizer tab does. The
// parameters after it have that group name; those before any group have none.
// Other assignments, such as strings or lists, are not parameters.

const ASSIGNMENT = /^([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?|true|false)\s*;\s*(?:\/\/\s*\[([^\]]*)\])?/;
const STOP = /^(module|function)\b|^\/\*\s*\[Hidden\]\s*\*\//;
const GROUP = /^\/\*\s*\[([^\]]+)\]\s*\*\/$/;

// Returns [{ name, type, value, min, max, step, description, group }]. `type`
// is 'number' or 'boolean'. `min`, `max`, `description` and `group` are null
// when the script does not give them. `step` is 1 for whole numbers without a step in
// the range, and null for true/false parameters.
export function parseParameters(source) {
  const parameters = [];
  let comment = null;
  let group = null;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (STOP.test(line)) break;
    const groupMatch = GROUP.exec(line);
    if (groupMatch) {
      group = groupMatch[1].trim();
      comment = null;
      continue;
    }
    const match = ASSIGNMENT.exec(line);
    if (match) {
      const [, name, valueText, rangeText] = match;
      if (valueText === 'true' || valueText === 'false') {
        parameters.push({ name, type: 'boolean', value: valueText === 'true', min: null, max: null, step: null, description: comment, group });
        comment = null;
        continue;
      }
      const value = Number(valueText);
      const range = parseRange(rangeText);
      const wholeNumbers = Number.isInteger(value) && (range ? [range.min, range.max].every(Number.isInteger) : true);
      parameters.push({
        name,
        type: 'number',
        value,
        min: range?.min ?? null,
        max: range?.max ?? null,
        step: range?.step ?? (wholeNumbers ? 1 : null),
        description: comment,
        group
      });
    }
    comment = line.startsWith('//') ? line.replace(/^\/\/\s*/, '') || null : null;
  }
  return parameters;
}

// "[1:20]" gives { min: 1, max: 20 }; "[0:0.1:2]" gives { min: 0, step: 0.1, max: 2 }.
// Anything else, such as a dropdown list, gives null.
function parseRange(text) {
  if (text == null) return null;
  const parts = text.split(':').map((part) => part.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => part === '' || !Number.isFinite(Number(part)))) return null;
  const numbers = parts.map(Number);
  return numbers.length === 2 ? { min: numbers[0], max: numbers[1] } : { min: numbers[0], step: numbers[1], max: numbers[2] };
}

// Returns `value` as a number inside the parameter's range, rounded to its
// step. Returns the parameter's default when `value` is not a number.
// For a true/false parameter, returns `value` as true or false.
export function clampValue(parameter, value) {
  if (parameter.type === 'boolean') return value == null || value === '' ? parameter.value : value === true || value === 'true';
  let number = Number(value);
  if (value === '' || value == null || !Number.isFinite(number)) return parameter.value;
  if (parameter.min != null) number = Math.max(parameter.min, number);
  if (parameter.max != null) number = Math.min(parameter.max, number);
  if (parameter.step) {
    const base = parameter.min ?? 0;
    number = base + Math.round((number - base) / parameter.step) * parameter.step;
    // Remove floating-point noise, such as 0.30000000000000004.
    number = Number(number.toFixed(10));
  }
  return number;
}

// The messages a script prints with echo(), from the OpenSCAD log, such as
// 'Pause the print at 4 mm.' for the log line 'ECHO: "Pause the print at 4 mm."'.
// Only messages that are one string are returned.
export function echoMessages(log) {
  return [...log.matchAll(/^ECHO: "((?:[^"\\]|\\.)*)"\s*$/gm)].map((match) => match[1].replace(/\\(.)/g, '$1'));
}

// The OpenSCAD arguments that set each parameter: ["-D", "Width=4", ...].
export function defineArguments(parameters, values) {
  return parameters.flatMap((parameter) => ['-D', `${parameter.name}=${clampValue(parameter, values[parameter.name])}`]);
}
