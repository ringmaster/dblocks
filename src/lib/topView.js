// Renders a small top-down picture of a block for the merge dialog's grid.
// The grid turns the picture with CSS, so the picture must look straight down with +Y up.
// three.js is the copy that Online 3D Viewer already uses, so the page holds one copy.

import * as THREE from 'three';

const SIZE = 256;
const BLOCK_COLOR = 0xc4a066; // the viewer's model colour

// Returns { render(triangles) -> Promise<Blob>, dispose() }.
// `triangles` is a Float32Array with 9 numbers per triangle (see stl.js).
export function createTopViewRenderer() {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(SIZE, SIZE, false);

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x443c30, 1.4));
  // A low light from the front left gives walls and edges a shadow side, so their direction is easy to see.
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(-1, -1.2, 0.9);
  scene.add(key);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  camera.up.set(0, 1, 0);

  async function render(triangles) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(triangles, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const material = new THREE.MeshStandardMaterial({ color: BLOCK_COLOR, roughness: 0.85 });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    try {
      const box = geometry.boundingBox;
      const center = box.getCenter(new THREE.Vector3());
      const half = Math.max(box.max.x - box.min.x, box.max.y - box.min.y) / 2;
      const height = box.max.z - box.min.z;
      camera.left = -half;
      camera.right = half;
      camera.top = half;
      camera.bottom = -half;
      camera.position.set(center.x, center.y, box.max.z + 10);
      camera.near = 1;
      camera.far = height + 20;
      camera.lookAt(center.x, center.y, box.min.z);
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      return await new Promise((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The top view could not be drawn.'))), 'image/webp', 0.85)
      );
    } finally {
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
    }
  }

  return { render, dispose: () => renderer.dispose() };
}
