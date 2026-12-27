import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { CoordinateProbeLayer } from '../src/coordinate-probe-layer.js';
import { computeSliceSphereSection, SliceViews } from '../src/slices.js';

const bounds = new THREE.Box3(new THREE.Vector3(-40, -50, -60), new THREE.Vector3(40, 50, 60));
const center = [1, 2, 3];

function makeLayer(context) {
  const layer = new CoordinateProbeLayer();
  layer.setPoint(center, bounds);
  layer.setActive(true);
  context.after(() => layer.dispose());
  return layer;
}

function ray(origin, direction = [0, 0, -1]) {
  const unit = new THREE.Vector3(...direction).normalize();
  return new THREE.Raycaster(new THREE.Vector3(...origin), unit);
}

function color(object) {
  return object.material.color.getHexString();
}

for (const [tone, ink, accent, opacity] of [
  ['light', '2c3643', '3b6cf6', 0.58],
  ['dark', 'cfd8e3', '6390ff', 0.62],
]) {
  test(tone + ' unlocked probe highlights axis targets and leaves the center idle', t => {
    const layer = makeLayer(t);
    layer.setTheme(tone === 'dark');
    assert.equal(layer.sphere.material.opacity, 0.18);
    const tinted = [layer.sphere, layer.dot, ...layer.rings, ...layer.previewGroup.children];
    for (const object of tinted) {
      assert.equal(color(object), accent);
    }
    assert.equal(layer.lines.length, 3);
    assert.equal(layer.handles.length, 6);
    for (const object of [...layer.lines, ...layer.handles]) assert.equal(color(object), ink);
    for (const line of layer.lines) assert.equal(line.material.opacity, opacity);
    layer.setHoverTarget({ kind: 'axis-handle', axis: 1, sign: -1 });
    assert.equal(layer.cursor, 'pointer');
    assert.deepEqual(layer.lines.map(color), [ink, accent, ink]);
    assert.equal(layer.lines[1].material.opacity, 0.92);
    for (const handle of layer.handles) {
      const { probeAxis, probeSign } = handle.userData;
      assert.equal(handle.geometry.parameters.radius, 1.95);
      assert.equal(color(handle), probeAxis === 1 ? accent : ink);
      assert.equal(handle.scale.x, probeAxis === 1 && probeSign === -1 ? 1.25 : 1);
      if (probeAxis === 1) assert.equal(handle.material.opacity, 0.95);
    }
    layer.setTheme(tone === 'dark', '#408abc');
    assert.equal(color(layer.lines[1]), '408abc');
    layer.setHoverTarget({ kind: 'axis-line', axis: 1 });
    assert.equal(layer.cursor, 'pointer');
    assert.equal(layer.handles[2].scale.x, 1.12);
    assert.equal(layer.handles[3].scale.x, 1.12);
    layer.setHoverTarget({ kind: 'center-sphere' });
    for (const object of [...layer.lines, ...layer.handles]) {
      assert.equal(color(object), ink);
      assert.equal(object.scale.x, 1);
    }
    assert.equal(layer.cursor, '');
    assert.equal(layer.halo.scale.x, 1);
    assert.equal(layer.rings[0].material.opacity, 0.62);
    assert.equal(layer.sphere.material.opacity, 0.18);
    layer.setHoverTarget(null);
    assert.equal(layer.cursor, '');
    assert.equal(layer.halo.scale.x, 1);
    assert.equal(layer.rings[0].material.opacity, 0.62);
  });
}

test('only the locked axis has arrows and a beam, even after moving or changing theme', t => {
  const layer = makeLayer(t);
  const highlights = [
    ...layer.axisBeams, ...layer.ghostAxisBeams, ...layer.axisCones, ...layer.ghostAxisCones,
  ];
  assert.ok(highlights.every(mesh => !mesh.visible));
  layer.setSelectedAxis(1);
  layer.setPoint([-8, 15, 9], bounds);
  layer.setTheme(true, '#ab4411');
  assert.equal(layer.selectedAxis, 1);
  assert.deepEqual(layer.lines.map(line => line.material.opacity), [0.2, 0.98, 0.2]);
  assert.deepEqual(layer.ghostLines.map(line => line.material.opacity), [0.08, 0.36, 0.08]);
  assert.equal(layer.halo.scale.x, 1.12);
  assert.equal(layer.handles[2].scale.x, 1.28);
  assert.equal(layer.handles[0].scale.x, 0.85);
  assert.equal(layer.handles[0].material.opacity, 0.32);
  for (const beams of [layer.axisBeams, layer.ghostAxisBeams]) {
    assert.deepEqual(beams.map(beam => beam.visible), [false, true, false]);
    assert.equal(color(beams[1]), 'ab4411');
  }
  for (const cones of [layer.axisCones, layer.ghostAxisCones]) {
    assert.deepEqual(cones.map(cone => cone.visible), [false, false, true, true, false, false]);
    for (const [index, cone] of cones.entries()) {
      const handle = layer.handles[index];
      const { probeAxis, probeSign } = handle.userData;
      const direction = new THREE.Vector3(0, 1, 0).applyQuaternion(cone.quaternion);
      assert.ok(direction.getComponent(probeAxis) * probeSign > 0.999);
      assert.ok(cone.position.clone().sub(handle.position).dot(direction) > 0);
      assert.equal(color(cone), 'ab4411');
    }
  }
  for (const [axis, shaft] of layer.axisHitMeshes.entries()) {
    const start = layer.handles[axis * 2].position;
    const end = layer.handles[axis * 2 + 1].position;
    for (const mesh of [shaft, layer.axisBeams[axis], layer.ghostAxisBeams[axis]]) {
      assert.deepEqual(mesh.position, start.clone().lerp(end, 0.5));
      assert.equal(mesh.scale.y, start.distanceTo(end));
      const direction = new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.quaternion);
      assert.ok(direction.getComponent(axis) > 0.999);
    }
  }
  layer.setHoverTarget({ kind: 'axis-line', axis: 0 });
  assert.equal(layer.cursor, 'pointer');
  assert.equal(layer.lines[0].material.opacity, 0.72);
  assert.equal(layer.handles[0].material.opacity, 0.88);
  layer.setHoverTarget({ kind: 'axis-line', axis: 1 });
  assert.equal(layer.cursor, 'grab');
  assert.equal(layer.handles[2].scale.x, 1.38);
  layer.setHoverTarget({ kind: 'center-sphere' });
  assert.equal(layer.cursor, 'grab');
  assert.equal(layer.halo.scale.x, 1.24);
  assert.equal(layer.ghostHalo.scale.x, 1.24);
  assert.equal(layer.rings[0].material.opacity, 0.98);
  layer.setSelectedAxis(3);
  assert.equal(layer.selectedAxis, null);
  assert.ok(highlights.every(mesh => !mesh.visible));
  layer.setSelectedAxis(0);
  layer.setActive(false);
  assert.equal(layer.selectedAxis, null);
});

test('overlapping endpoints prefer the locked axis and otherwise use the nearest hit', t => {
  const layer = makeLayer(t);
  const near = layer.handles[1].position;
  const far = layer.handles[3].position;
  const direction = far.clone().sub(near).normalize();
  const origin = near.clone().addScaledVector(direction, -20);
  const aligned = new THREE.Raycaster(origin, direction);
  assert.equal(layer.pickTarget(aligned).axis, 0);
  layer.setSelectedAxis(1);
  assert.equal(layer.pickTarget(aligned).axis, 1);
});

test('endpoints win over the center and the center wins over the shafts within its radius', t => {
  const layer = makeLayer(t);
  assert.equal(layer.hitMeshes.length, 6);
  for (const hit of layer.hitMeshes) assert.equal(hit.geometry.parameters.radius, 5);
  const throughCenter = ray([1, 2, 30]);
  const handle = layer.pickTarget(throughCenter);
  assert.equal(handle.kind, 'axis-handle');
  assert.equal(handle.axis, 2);
  assert.equal(handle.sign, -1);
  const diagonal = ray([31, 32, 33], [-1, -1, -1]);
  assert.equal(layer.pickTarget(diagonal).kind, 'center-sphere');
  assert.equal(layer.pickHandle(diagonal), null);
  layer.setRadius(1);
  assert.equal(layer.centerHit.scale.x, 5.5);
  assert.equal(layer.pickTarget(ray([6.2, 2, 100])).kind, 'center-sphere');
  const shaft = layer.pickTarget(ray([9, 2, 100]));
  assert.equal(shaft.kind, 'axis-line');
  assert.equal(shaft.axis, 0);
  assert.equal(layer.pickTarget(ray([20, 22, 100])), null);
  layer.setRadius(10);
  assert.equal(layer.pickTarget(ray([9, 2, 100])).kind, 'center-sphere');
  layer.setActive(false);
  assert.equal(layer.pickTarget(diagonal), null);
  assert.equal(layer.pickTarget(throughCenter), null);
});

test('view plane and axis projections clamp in world mm and tolerate parallel rays', t => {
  const layer = makeLayer(t);
  const anchor = new THREE.Vector3(...center);
  const far = ray([90, -100, 20]);
  assert.deepEqual(layer.projectDragOnAxis(far, 0, center, bounds), [40, 2, 3]);
  assert.deepEqual(layer.projectDragOnAxis(far, 1, anchor, bounds), [1, -50, 3]);
  assert.deepEqual(layer.projectDragOnAxis(far, 2, anchor, bounds), center);
  assert.deepEqual(layer.projectDragOnAxis(far, 0, center), [90, 2, 3]);
  assert.deepEqual(layer.projectDragOnViewPlane(far, anchor, [0, 0, -1], bounds), [40, -50, 3]);
  assert.deepEqual(layer.projectDragOnViewPlane(far, anchor, [1, 0, 0], bounds), center);
  const normal = new THREE.Vector3(1, 0, 1);
  const oblique = layer.projectDragOnViewPlane(ray([6, 7, 25]), anchor, normal, bounds);
  assert.ok(Math.abs(oblique[2] + 2) < 1e-10);
  assert.deepEqual(oblique.slice(0, 2), [6, 7]);
  assert.deepEqual(anchor.toArray(), center);
  assert.deepEqual(normal.toArray(), [1, 0, 1]);
});

test('moving and clearing the dashed preview preserves every committed position', t => {
  const layer = makeLayer(t);
  const committed = layer.group.children.filter(child => child !== layer.previewGroup);
  const positions = () => committed.map(child => ({
    position: child.position.toArray(),
    endpoints: child.isLine ? [...child.geometry.attributes.position.array] : null,
  }));
  const initial = positions();
  assert.equal(layer.previewGroup.visible, false);
  layer.setHoverTarget({ kind: 'center-sphere' });
  layer.setPreviewPoint([80, -90, 30], bounds);
  assert.equal(layer.cursor, 'grabbing');
  assert.deepEqual(layer.previewPoint, [40, -50, 30]);
  assert.equal(layer.previewGroup.visible, true);
  assert.equal(layer.previewSphere.material.opacity, 0.14);
  assert.equal(layer.previewRings.length, 3);
  for (const line of [...layer.previewRings, layer.previewGuide]) {
    assert.ok(line.material.isLineDashedMaterial);
    assert.ok(line.geometry.attributes.lineDistance.getX(1) > 0);
  }
  layer.setPreviewPoint([4, 6, 3], bounds);
  const guide = layer.previewGuide.geometry.attributes;
  assert.deepEqual([...guide.position.array], [...center, 4, 6, 3]);
  assert.equal(layer.previewGuide.geometry.attributes.lineDistance.getX(1), 5);
  assert.deepEqual(layer.previewSphere.position.toArray(), [4, 6, 3]);
  assert.deepEqual(positions(), initial);
  assert.deepEqual(layer.point, center);
  layer.clearPreview();
  assert.equal(layer.previewPoint, null);
  assert.equal(layer.previewGroup.visible, false);
  assert.deepEqual(positions(), initial);
  layer.setRadius(9);
  assert.equal(layer.previewSphere.scale.x, 9);
  layer.setPreviewPoint([1, -4, 8], bounds);
  layer.setPoint(layer.previewPoint, bounds);
  assert.deepEqual(layer.sphere.position.toArray(), [1, -4, 8]);
  assert.equal(layer.previewPoint, null);
});

test('nested and shared GPU resources are disposed exactly once', () => {
  const layer = new CoordinateProbeLayer();
  const counts = new Map();
  layer.group.traverse(child => {
    if (!child.geometry) return;
    counts.set(child.geometry, 0);
    counts.set(child.material, 0);
  });
  for (const resource of counts.keys()) {
    resource.addEventListener('dispose', () => counts.set(resource, counts.get(resource) + 1));
  }
  layer.dispose();
  for (const count of counts.values()) assert.equal(count, 1);
  assert.equal(layer.group.children.length, 0);
});

test('solid probe mode switches to dual-pass occlusion without breaking translucent overlay mode', t => {
  const layer = makeLayer(t);
  assert.equal(layer.occludedMode, false);
  assert.equal(layer.ghostGroup.visible, false);
  assert.equal(layer.dot.material.depthTest, false);

  layer.setSelectedAxis(2);
  layer.setOccludedMode(true);
  for (const mesh of [layer.axisBeams[2], layer.axisCones[4], layer.axisCones[5]]) {
    assert.equal(mesh.visible, true);
    assert.equal(mesh.material.depthTest, true);
    assert.equal(mesh.material.depthFunc, THREE.LessEqualDepth);
  }
  const ghosts = [layer.ghostAxisBeams[2], ...layer.ghostAxisCones.slice(4)];
  assert.deepEqual(ghosts.map(mesh => mesh.material.opacity), [0.32, 0.34, 0.34]);
  for (const mesh of ghosts) {
    assert.equal(mesh.parent, layer.ghostGroup);
    assert.equal(mesh.visible, true);
    assert.equal(mesh.material.depthFunc, THREE.GreaterDepth);
  }
  assert.equal(layer.occludedMode, true);
  assert.equal(layer.ghostGroup.visible, true);
  assert.equal(layer.dot.material.depthTest, true);
  assert.equal(layer.dot.material.depthFunc, THREE.LessEqualDepth);
  assert.equal(layer.ghostDot.material.depthTest, true);
  assert.equal(layer.ghostDot.material.depthFunc, THREE.GreaterDepth);
  assert.ok(layer.ghostDot.material.opacity < 0.3);
  assert.deepEqual(layer.ghostDot.position.toArray(), center);

  layer.setOccludedMode(false);
  assert.equal(layer.axisBeams[2].material.depthTest, false);
  assert.equal(layer.axisCones[4].material.depthTest, false);
  assert.equal(layer.ghostGroup.visible, false);
  assert.equal(layer.dot.material.depthTest, false);
});

test('solid sections account for slice depth, tangency and unequal pixel scales', () => {
  const plane = { axis: 1, u: 0, v: 2 };
  const viewport = { worldToPixel: ([x, , z]) => [10 + 2 * x, 80 - 3 * z] };
  const section = depth => computeSliceSphereSection(plane, viewport, [0, depth, 0], center, 5);
  assert.deepEqual(section(5), {
    cx: 12, cy: 71, rx: 8, ry: 12, sectionRadiusMm: 4, distanceMm: 3,
  });
  assert.equal(section(-3).sectionRadiusMm, 0);
  assert.equal(section(-3.01), null);
});

function makeElement() {
  return {
    style: {},
    setAttribute() {},
    addEventListener(type, listener) {
      this[type] = event => listener({ ...event, type });
    },
  };
}

function makeSection() {
  const ctx = {
    circles: [],
    dash: [],
    createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData() {
      this.circles = [];
    },
    save() {},
    restore() {
      this.dash = [];
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    arc() {},
    setLineDash(pattern) {
      this.dash = pattern;
    },
    ellipse(x, y, rx, ry) {
      this.circles.push({ x, y, rx, ry, dashed: this.dash.length > 0 });
    },
  };
  const canvas = {
    ...makeElement(),
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 220, height: 220 }),
    setPointerCapture(id) {
      this.captured = id;
    },
    hasPointerCapture(id) {
      return this.captured === id;
    },
    releasePointerCapture(pointerId) {
      this.captured = null;
      this.lostpointercapture({ pointerId });
    },
  };
  const parts = { canvas, input: makeElement(), h3: {}, output: {} };
  return { querySelector: selector => parts[selector] };
}

const pointer = { pointerId: 7, isPrimary: true, button: 0, clientX: 110, clientY: 110 };

function makeSlices(context) {
  const root = { ownerDocument: { createElement: makeSection }, append() {} };
  const calls = [];
  const views = new SliceViews(root, {
    onPick: (id, point) => calls.push(['pick', id, point]),
    onProbePreview: point => calls.push(['preview', point]),
    onProbeCommit: point => calls.push(['commit', point]),
    onProbeCancel: () => calls.push(['cancel']),
  });
  const identity = new THREE.Matrix4().toArray();
  views.setVolume({
    dims: [21, 21, 21],
    spacing: [1, 1, 1],
    affine: identity,
    inverseAffine: identity,
    data: new Uint8Array(21 ** 3).fill(1),
  });
  views.setSphereProbe(views.world, 3);
  const frames = new Map();
  const originalRequest = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = callback => {
    const id = Symbol();
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  context.after(() => {
    if (originalRequest) globalThis.requestAnimationFrame = originalRequest;
    else delete globalThis.requestAnimationFrame;
    if (originalCancel) globalThis.cancelAnimationFrame = originalCancel;
    else delete globalThis.cancelAnimationFrame;
  });
  function flush() {
    for (const [id, callback] of frames) {
      frames.delete(id);
      callback();
    }
  }
  return { views, calls, frames, flush, ...views.planes[0] };
}

test('all three slices show a separate projected ghost while solid sections stay fixed', t => {
  const { views } = makeSlices(t);
  const solid = views.planes.map(plane => plane.ctx.circles[0]);
  const next = [16, 18, 17];
  views.setSpherePreview(next, 3);
  next[0] = 0;
  for (const [index, plane] of views.planes.entries()) {
    const [original, ghost] = plane.ctx.circles;
    assert.deepEqual(original, solid[index]);
    assert.equal(original.dashed, false);
    assert.equal(ghost.dashed, true);
    assert.deepEqual([ghost.x, ghost.y], plane.viewport.worldToPixel([16, 18, 17]));
  }
  views.setSpherePreview(null);
  for (const plane of views.planes) assert.equal(plane.ctx.circles.length, 1);
  assert.deepEqual(views.sphereProbe.center, [10, 10, 10]);
});

test('release samples its own coordinates once, even with a pending frame and click', t => {
  const { views, calls, canvas, frames, flush } = makeSlices(t);
  canvas.pointerdown(pointer);
  canvas.pointermove({ ...pointer, clientX: 100 });
  canvas.pointermove({ ...pointer, clientX: 220 });
  assert.equal(frames.size, 1);
  flush();
  assert.deepEqual(views.spherePreview.center, [20.5, 10, 10]);
  assert.deepEqual(views.world, [10, 10, 10]);
  canvas.pointermove({ ...pointer, clientX: 70 });
  const release = { ...pointer, clientX: 0, clientY: 220 };
  canvas.pointerup(release);
  canvas.pointerup(release);
  canvas.click(release);
  flush();
  assert.deepEqual(calls, [['preview', [20.5, 10, 10]], ['commit', [-0.5, -0.5, 10]]]);
  assert.equal(views.spherePreview, null);
  assert.equal(canvas.captured, null);
  assert.deepEqual(views.sphereProbe.center, [10, 10, 10]);
  canvas.pointerdown(pointer);
  canvas.pointerup(pointer);
  canvas.click(pointer);
  assert.deepEqual(calls.slice(2), [['commit', [10, 10, 10]]]);
});

for (const reason of ['pointercancel', 'lostpointercapture', 'cancelProbeDrag']) {
  test(reason + ' clears the ghost once and cannot commit or select', t => {
    const { views, calls, canvas, frames, flush } = makeSlices(t);
    canvas.pointerdown(pointer);
    canvas.pointermove({ ...pointer, clientX: 0 });
    flush();
    canvas.pointermove({ ...pointer, clientX: 120 });
    canvas.pointerup({ ...pointer, pointerId: 8 });
    assert.ok(views.spherePreview);
    if (reason === 'cancelProbeDrag') views.cancelProbeDrag();
    else canvas[reason](pointer);
    assert.equal(frames.size, 0);
    assert.equal(views.cancelProbeDrag(), false);
    canvas.pointerup(pointer);
    canvas.lostpointercapture(pointer);
    canvas.click(pointer);
    assert.equal(views.spherePreview, null);
    assert.deepEqual(views.sphereProbe.center, [10, 10, 10]);
    assert.deepEqual(calls, [['preview', [-0.5, 10, 10]], ['cancel']]);
  });
}

test('wheel and slider browse without changing the committed center or emitting callbacks', t => {
  const { views, calls, canvas, slider } = makeSlices(t);
  canvas.wheel({ deltaY: -2, preventDefault() {} });
  assert.deepEqual(views.world, [10, 10, 9]);
  slider.value = '5';
  slider.input({});
  assert.deepEqual(views.world, [10, 10, 5]);
  assert.equal(views.planes[0].ctx.circles.length, 0);
  assert.deepEqual(views.sphereProbe.center, [10, 10, 10]);
  assert.deepEqual(calls, []);
});

test('leaving probe mode during capture cancels even before the first preview frame', t => {
  const { views, calls, canvas, flush } = makeSlices(t);
  assert.equal(canvas.style.cursor, 'crosshair');
  canvas.pointerdown(pointer);
  assert.equal(canvas.style.cursor, 'grabbing');
  canvas.pointermove({ ...pointer, clientX: 55 });
  views.setSphereProbe(null);
  flush();
  canvas.pointerup(pointer);
  canvas.click(pointer);
  assert.deepEqual(calls, [['cancel']]);
  assert.equal(canvas.style.cursor, '');
  assert.equal(views.spherePreview, null);
});

test('ordinary slice scrubbing emits only picks and suppresses the trailing click', t => {
  const { views, calls, canvas, flush } = makeSlices(t);
  views.setSphereProbe(null);
  canvas.pointerdown(pointer);
  canvas.pointermove({ ...pointer, clientX: 0 });
  flush();
  canvas.pointerup(pointer);
  canvas.click(pointer);
  assert.deepEqual(calls, [['pick', 1, [-0.5, 10, 10]], ['pick', 1, [10, 10, 10]]]);
});
