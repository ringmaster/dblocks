// OpenSCAD scripts that the page can run to make models on request.
// Each script's parameters come from the script itself (see scad.js).
//
// id        a short name for the generator
// title     shown at the top of the dialog
// summary   one sentence under the title
// source    the OpenSCAD script, as text
// labels    optional on-screen names for parameters, keyed by parameter name
// fileName  the download name for a set of parameter values
// size      the footprint in mm for a set of parameter values, shown under the fields
// tools     optional companion models, each { label, source, fileName, showWhen }.
//           After each render, the dialog also renders each tool whose
//           showWhen(values) is true, and shows a download link with the
//           script's messages. A tool parameter with the same name as a
//           generator parameter gets the generator's value; the others keep
//           the tool's defaults.
// groups    optional settings for the script's parameter groups, keyed by group name.
//           Each group shows as a closed section. `showWhen(values)` hides it
//           when it returns false.

import gridSource from '../scad/Grid.scad?raw';
import pusherSource from '../scad/MagnetPusher.scad?raw';

// One grid square, in mm.
const SQUARE_MM = 35;

export const GENERATORS = [
  {
    id: 'grid',
    title: 'Make a grid',
    summary: 'A classic grid base of any size, made from Grid.scad. It can hold magnet balls so grids stick together.',
    source: gridSource,
    // In Grid.scad, "Height" is the number of squares front to back.
    labels: { Width: 'Squares across', Height: 'Squares deep' },
    groups: { 'Magnet holes': { showWhen: (values) => values.Magnets } },
    // The pusher gets the grid's BallDiameter, so its plunger fits the holes.
    tools: [
      {
        label: 'Download a tool that pushes the balls in',
        source: pusherSource,
        fileName: (values) => `Magnet pusher ${values.BallDiameter} mm.stl`,
        showWhen: (values) => values.Magnets
      }
    ],
    fileName: (values) => `Grid ${values.Width}x${values.Height}${values.Magnets ? ' magnets' : ''}.stl`,
    size: (values) => [values.Width * SQUARE_MM, values.Height * SQUARE_MM]
  }
];
