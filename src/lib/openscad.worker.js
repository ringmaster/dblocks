// Runs OpenSCAD (openscad-wasm) on a script and returns the STL. Based on the
// worker in ~/Projects/openscad-online3dviewer.
//
// Message in:   { requestId, source, args }   args are extra OpenSCAD arguments, such as ["-D", "Width=4"]
// Messages out: { type: 'phase', requestId, label }
//               { type: 'done', requestId, stl: ArrayBuffer, log }
//               { type: 'error', requestId, message, log }

let modulePromise = null;

self.addEventListener('message', async (event) => {
  const { requestId, source, args } = event.data;
  const logLines = [];
  const log = (text) => logLines.push(String(text));

  try {
    self.postMessage({ type: 'phase', requestId, label: 'Loading OpenSCAD' });
    if (!modulePromise) {
      modulePromise = import('openscad-wasm').catch((error) => {
        modulePromise = null;
        throw error;
      });
    }
    const { createOpenSCAD } = await modulePromise;

    // OpenSCAD's main function runs once per instance, so each render gets a new one.
    const openscad = await createOpenSCAD({ noInitialRun: true, print: log, printErr: log });
    const instance = openscad.getInstance();

    self.postMessage({ type: 'phase', requestId, label: 'Making the model' });
    instance.FS.writeFile('/input.scad', source);
    const exitCode = instance.callMain(['/input.scad', ...args, '-o', '/output.stl']);
    if (typeof exitCode === 'number' && exitCode !== 0) throw new Error(`OpenSCAD stopped with exit code ${exitCode}`);

    const output = instance.FS.readFile('/output.stl');
    const bytes = typeof output === 'string' ? new TextEncoder().encode(output) : output;
    const stl = bytes.slice().buffer;
    self.postMessage({ type: 'done', requestId, stl, log: logLines.join('\n') }, [stl]);
  } catch (error) {
    self.postMessage({ type: 'error', requestId, message: error instanceof Error ? error.message : String(error), log: logLines.join('\n') });
  }
});
