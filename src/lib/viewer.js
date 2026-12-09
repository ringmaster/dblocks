// Creates an Online 3D Viewer inside `element`, set up the same way for every
// 3D view on the page. Online 3D Viewer includes three.js (about 1 MB), so it
// is imported only when a view opens.
//
// Resolves to { show(parts, fileName, { keepCamera }), destroy() }.
// With keepCamera, the new model is shown from the camera of the one before,
// such as when switching between colored versions of the same block.
// onLoaded() runs when a model is on screen; onFailed() when it cannot be read.
export async function createViewer(element, { onLoaded, onFailed }) {
  const OV = await import('online-3d-viewer');
  let keptCamera = null;
  const embedded = new OV.EmbeddedViewer(element, {
    backgroundColor: new OV.RGBAColor(0, 0, 0, 0),
    defaultColor: new OV.RGBColor(196, 160, 102),
    edgeSettings: new OV.EdgeSettings(false, new OV.RGBColor(40, 34, 28), 30),
    onModelLoaded: () => {
      // Online 3D Viewer turns the Z-up STL into its own Y-up scene on import.
      // Look from the front right and above, like the pictures in the set
      // PDFs, then zoom to fit.
      const viewer = embedded.GetViewer();
      if (keptCamera) {
        viewer.SetCamera(keptCamera);
        keptCamera = null;
        onLoaded();
        return;
      }
      const sphere = viewer.GetBoundingSphere(() => true);
      const c = sphere.center;
      const eye = new OV.Coord3D(c.x + 1.0, c.y + 1.1, c.z + 1.3);
      viewer.SetCamera(new OV.Camera(eye, new OV.Coord3D(c.x, c.y, c.z), new OV.Coord3D(0, 1, 0), 45));
      viewer.FitSphereToWindow(sphere, false);
      onLoaded();
    },
    onModelLoadFailed: onFailed
  });
  const resizeObserver = new ResizeObserver(() => embedded.Resize());
  resizeObserver.observe(element);

  return {
    // `parts` is anything the File constructor takes, such as a list of chunks.
    show(parts, fileName, { keepCamera = false } = {}) {
      keptCamera = keepCamera ? embedded.GetViewer().GetCamera().Clone() : null;
      const type = fileName.toLowerCase().endsWith('.ply') ? 'application/octet-stream' : 'model/stl';
      embedded.LoadModelFromFileList([new File(parts, fileName, { type })]);
    },
    destroy() {
      resizeObserver.disconnect();
      embedded.Destroy();
    }
  };
}
