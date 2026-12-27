import * as THREE from 'three';

const LIGHT = { ink: '#2c3643', opacity: 0.58, accent: '#3b6cf6' };
const DARK = { ink: '#cfd8e3', opacity: 0.62, accent: '#6390ff' };
const LOCAL_UP = new THREE.Vector3(0, 1, 0);

export function isProbeAxisTarget(target) {
  return target?.kind === 'axis-handle' || target?.kind === 'axis-line';
}

const OVERLAY = {
  transparent: true,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
};
const GHOST_OCCLUDED = {
  transparent: true,
  depthTest: true,
  depthFunc: THREE.GreaterDepth,
  depthWrite: false,
  toneMapped: false,
};

function overlayMesh(geometry, opacity, order) {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ ...OVERLAY, opacity }));
  mesh.renderOrder = order;
  return mesh;
}

function ghostMesh(geometry, opacity, order) {
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ ...GHOST_OCCLUDED, opacity }),
  );
  mesh.renderOrder = order;
  return mesh;
}

function component(point, axis) {
  return point.isVector3 ? point.getComponent(axis) : point[axis];
}

function vector(point) {
  return point.isVector3 ? point.clone() : new THREE.Vector3().fromArray(point);
}

function clampPoint(point, bounds) {
  if (bounds) point.clamp(vector(bounds.min), vector(bounds.max));
  return point.toArray();
}

function makeRings(group, material, order) {
  // Repeat the first point so the closing segment has a continuous dash distance.
  const circle = new THREE.BufferGeometry().setFromPoints(
    new THREE.EllipseCurve(0, 0, 1, 1).getPoints(96),
  );
  const rings = [];
  for (let axis = 0; axis < 3; axis++) {
    const ring = new THREE.Line(circle, material);
    if (axis === 0) ring.rotation.y = Math.PI / 2;
    if (axis === 1) ring.rotation.x = Math.PI / 2;
    ring.renderOrder = order;
    group.add(ring);
    rings.push(ring);
  }
  if (material.isLineDashedMaterial) rings[0].computeLineDistances();
  return rings;
}

function makeLine(material, order) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  const line = new THREE.Line(geometry, material);
  line.renderOrder = order;
  return line;
}

/** All lengths are in the atlas's world millimetres, including the pointer targets. */
export class CoordinateProbeLayer {
  constructor() {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.point = [0, 0, 0];
    this.lines = [];
    this.handles = [];
    this.hitMeshes = [];
    this.selectedAxis = null;
    this.axisHitMeshes = [];
    this.axisBeams = [];
    this.axisCones = [];
    this.hoverTarget = null;
    this.occludedMode = false;

    this.sphere = overlayMesh(new THREE.SphereGeometry(1, 32, 24), 0.18, 6);
    this.dot = overlayMesh(new THREE.SphereGeometry(1.4, 20, 16), 1, 8);
    this.halo = overlayMesh(new THREE.SphereGeometry(2.4, 20, 16), 0.26, 7);
    this.group.add(this.sphere, this.halo, this.dot);

    const ringMaterial = new THREE.LineBasicMaterial({ ...OVERLAY, opacity: 0.62 });
    this.rings = makeRings(this.group, ringMaterial, 7);
    const handleGeometry = new THREE.SphereGeometry(1.95, 20, 16);
    const hitGeometry = new THREE.SphereGeometry(5, 20, 16);
    const shaftGeometry = new THREE.CylinderGeometry(3.2, 3.2, 1, 10, 1, true);
    const beamGeometry = new THREE.CylinderGeometry(0.62, 0.62, 1, 12);
    const coneGeometry = new THREE.ConeGeometry(2.3, 5.4, 16);
    const hitMaterial = new THREE.MeshBasicMaterial({ ...OVERLAY, visible: false });
    this.centerHit = new THREE.Mesh(this.sphere.geometry, hitMaterial);
    this.centerHit.userData = { probeKind: 'center-sphere' };
    this.group.add(this.centerHit);

    for (let axis = 0; axis < 3; axis++) {
      const line = makeLine(new THREE.LineBasicMaterial(OVERLAY), 7);
      this.lines.push(line);
      const shaft = new THREE.Mesh(shaftGeometry, hitMaterial);
      shaft.userData = { probeKind: 'axis-line', probeAxis: axis };
      const beam = overlayMesh(beamGeometry, 0.95, 7);
      this.axisHitMeshes.push(shaft);
      this.axisBeams.push(beam);
      this.group.add(line, shaft, beam);
      for (const sign of [-1, 1]) {
        const handle = overlayMesh(handleGeometry, 1, 8);
        const hit = new THREE.Mesh(hitGeometry, hitMaterial);
        hit.renderOrder = 8;
        handle.userData = { probeKind: 'axis-handle', probeAxis: axis, probeSign: sign };
        hit.userData = { ...handle.userData };
        this.handles.push(handle);
        this.hitMeshes.push(hit);
        const cone = overlayMesh(coneGeometry, 0.98, 8);
        this.axisCones.push(cone);
        this.group.add(handle, hit, cone);
      }
    }
    this._createGhostPass(handleGeometry);
    this._createPreview();
    this.setRadius(6);
    this.setTheme(false);
  }

  _createGhostPass(handleGeometry) {
    // Dual-pass occlusion for Solid mode: occluded portions draw faintly behind the
    // opaque brain (GreaterDepth) while unobstructed parts draw sharply (LessEqualDepth).
    this.ghostGroup = new THREE.Group();
    this.ghostGroup.visible = false;
    this.group.add(this.ghostGroup);

    this.ghostSphere = ghostMesh(this.sphere.geometry, 0.06, 12);
    this.ghostDot = ghostMesh(this.dot.geometry, 0.24, 13);
    this.ghostHalo = ghostMesh(this.halo.geometry, 0.1, 12);
    this.ghostGroup.add(this.ghostSphere, this.ghostHalo, this.ghostDot);
    this.ghostAxisBeams = this.axisBeams.map(beam => ghostMesh(beam.geometry, 0.32, 12));
    this.ghostAxisCones = this.axisCones.map(cone => ghostMesh(cone.geometry, 0.34, 13));
    this.ghostGroup.add(...this.ghostAxisBeams, ...this.ghostAxisCones);

    const ghostRingMaterial = new THREE.LineBasicMaterial({ ...GHOST_OCCLUDED, opacity: 0.2 });
    this.ghostRings = [];
    for (const ring of this.rings) {
      const ghostRing = new THREE.Line(ring.geometry, ghostRingMaterial);
      ghostRing.rotation.copy(ring.rotation);
      ghostRing.renderOrder = 12;
      this.ghostGroup.add(ghostRing);
      this.ghostRings.push(ghostRing);
    }

    this.ghostLines = this.lines.map(line => {
      const ghostLine = new THREE.Line(
        line.geometry,
        new THREE.LineBasicMaterial({ ...GHOST_OCCLUDED, opacity: 0.18 }),
      );
      ghostLine.renderOrder = 12;
      this.ghostGroup.add(ghostLine);
      return ghostLine;
    });

    this.ghostHandles = this.handles.map(handle => {
      const ghostHandle = ghostMesh(handleGeometry, 0.28, 13);
      ghostHandle.userData = { ...handle.userData };
      this.ghostGroup.add(ghostHandle);
      return ghostHandle;
    });
  }

  setOccludedMode(enabled) {
    const next = Boolean(enabled);
    if (this.occludedMode === next) return;
    this.occludedMode = next;
    this.ghostGroup.visible = next;
    const visibleOrder = next ? 14 : null;
    const primaryMeshes = [
      [this.sphere, 6],
      [this.halo, 7],
      [this.dot, 8],
      ...this.rings.map(ring => [ring, 7]),
      ...this.lines.map(line => [line, 7]),
      ...this.axisBeams.map(beam => [beam, 7]),
      ...this.axisCones.map(cone => [cone, 8]),
      ...this.handles.map(handle => [handle, 8]),
    ];
    const updatedMaterials = new Set();
    for (const [object, defaultOrder] of primaryMeshes) {
      object.renderOrder = visibleOrder ?? defaultOrder;
      if (!updatedMaterials.has(object.material)) {
        object.material.depthTest = next;
        object.material.depthFunc = THREE.LessEqualDepth;
        object.material.needsUpdate = true;
        updatedMaterials.add(object.material);
      }
    }
  }

  _createPreview() {
    this.previewGroup = new THREE.Group();
    this.group.add(this.previewGroup);
    this.clearPreview();
    this.previewSphere = overlayMesh(this.sphere.geometry, 0.14, 9);
    this.previewDot = overlayMesh(new THREE.SphereGeometry(1.1, 16, 12), 1, 11);
    this.previewRings = makeRings(this.previewGroup, new THREE.LineDashedMaterial({
      ...OVERLAY, opacity: 0.9, dashSize: 1.8, gapSize: 1.2,
    }), 10);
    const endpoints = [];
    for (let axis = 0; axis < 3; axis++) {
      endpoints.push(new THREE.Vector3().setComponent(axis, -10));
      endpoints.push(new THREE.Vector3().setComponent(axis, 10));
    }
    this.previewCrosshair = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(endpoints),
      new THREE.LineBasicMaterial({ ...OVERLAY, opacity: 0.65 }),
    );
    this.previewCrosshair.renderOrder = 10;
    this.previewGuide = makeLine(new THREE.LineDashedMaterial({
      ...OVERLAY, opacity: 0.48, dashSize: 2, gapSize: 1.5,
    }), 9);
    this.previewGuide.computeLineDistances();
    this.previewGroup.add(
      this.previewSphere, this.previewDot, this.previewCrosshair, this.previewGuide,
    );
  }

  setPreviewPoint(xyz, bounds, dragAxis = null) {
    const clamped = clampPoint(vector(xyz), bounds);
    if (dragAxis === null) {
      this.previewPoint = clamped;
    } else {
      // Slice picks can start outside the brain shell. Keep both fixed coordinates intact.
      this.previewPoint = [...this.point];
      if (component(xyz, dragAxis) !== this.point[dragAxis]) {
        this.previewPoint[dragAxis] = clamped[dragAxis];
      }
    }
    for (const child of this.previewGroup.children) {
      if (child !== this.previewGuide) child.position.fromArray(this.previewPoint);
    }
    const geometry = this.previewGuide.geometry;
    const positions = geometry.attributes.position;
    positions.setXYZ(0, ...this.point);
    positions.setXYZ(1, ...this.previewPoint);
    positions.needsUpdate = true;
    geometry.boundingSphere = null;
    // Reuse the GPU buffer during dragging. The guide has just one segment.
    const distances = geometry.attributes.lineDistance;
    distances.setX(1, this.previewSphere.position.distanceTo(this.sphere.position));
    distances.needsUpdate = true;
    this.previewGroup.visible = true;
  }

  clearPreview() {
    this.previewGroup.visible = false;
    this.previewPoint = null;
  }

  setActive(active) {
    this.group.visible = Boolean(active);
    if (!active) {
      this.clearPreview();
      this.selectedAxis = null;
      this.setHoverTarget(null);
    }
  }

  setPoint(xyz, bounds) {
    this.point = xyz.isVector3 ? xyz.toArray() : [...xyz];
    this.clearPreview();
    const centeredObjects = [
      this.sphere,
      this.dot,
      this.halo,
      this.centerHit,
      ...this.rings,
      this.ghostSphere,
      this.ghostDot,
      this.ghostHalo,
      ...this.ghostRings,
    ];
    for (const object of centeredObjects) {
      object.position.fromArray(this.point);
    }
    this.handles.forEach((handle, index) => {
      const { probeAxis: axis, probeSign: sign } = handle.userData;
      const limit = sign < 0 ? bounds.min : bounds.max;
      const endpoint = handle.position.fromArray(this.point);
      endpoint.setComponent(axis, component(limit, axis) + sign * 4);
      this.ghostHandles[index].position.copy(endpoint);
      this.hitMeshes[index].position.copy(endpoint);
      const outward = new THREE.Vector3().setComponent(axis, sign);
      for (const cone of [this.axisCones[index], this.ghostAxisCones[index]]) {
        cone.quaternion.setFromUnitVectors(LOCAL_UP, outward);
        cone.position.copy(endpoint).addScaledVector(outward, cone.geometry.parameters.height / 2);
      }
      const geometry = this.lines[axis].geometry;
      const positions = geometry.attributes.position;
      positions.setXYZ(index % 2, endpoint.x, endpoint.y, endpoint.z);
      positions.needsUpdate = true;
      geometry.boundingSphere = null;
    });
    this.axisHitMeshes.forEach((shaft, axis) => {
      const start = this.handles[2 * axis].position;
      const end = this.handles[2 * axis + 1].position;
      const direction = new THREE.Vector3().setComponent(axis, 1);
      for (const mesh of [shaft, this.axisBeams[axis], this.ghostAxisBeams[axis]]) {
        mesh.position.lerpVectors(start, end, 0.5);
        mesh.quaternion.setFromUnitVectors(LOCAL_UP, direction);
        mesh.scale.y = start.distanceTo(end);
      }
    });
  }

  setRadius(radiusMm) {
    if (!Number.isFinite(radiusMm) || radiusMm <= 0) return;
    this.radiusMm = radiusMm;
    this.centerHit.scale.setScalar(Math.max(5.5, radiusMm));
    const scaled = [
      this.sphere,
      this.previewSphere,
      this.ghostSphere,
      ...this.rings,
      ...this.ghostRings,
      ...this.previewRings,
    ];
    for (const mesh of scaled) {
      mesh.scale.setScalar(radiusMm);
    }
    // Line distances are in unit-circle space. Keep dash lengths in millimetres.
    this.previewRings[0].material.scale = radiusMm;
  }

  setTheme(isDark, accentColor) {
    this.theme = isDark ? DARK : LIGHT;
    this.accentColor = accentColor ?? this.theme.accent;
    const accented = [
      this.sphere,
      this.dot,
      this.halo,
      this.rings[0],
      this.ghostSphere,
      this.ghostDot,
      this.ghostHalo,
      this.ghostRings[0],
    ];
    for (const object of accented) {
      object.material.color.set(this.accentColor);
    }
    for (const child of this.previewGroup.children) child.material.color.set(this.accentColor);
    this._syncVisualState();
  }

  setSelectedAxis(axis) {
    this.selectedAxis = [0, 1, 2].includes(axis) ? axis : null;
    this._syncVisualState();
  }

  setHoverTarget(target) {
    this.hoverTarget = target;
    this._syncVisualState();
  }

  _syncVisualState() {
    const target = this.hoverTarget;
    const hoveredAxis = isProbeAxisTarget(target) ? target.axis : null;
    const locked = this.selectedAxis !== null;
    this.lines.forEach((line, axis) => {
      const selected = axis === this.selectedAxis;
      const hovered = axis === hoveredAxis;
      const style = this._axisStyle(selected, hovered);
      line.material.color.set(selected || hovered ? this.accentColor : this.theme.ink);
      line.material.opacity = style.line;
      const ghostLine = this.ghostLines[axis];
      ghostLine.material.color.copy(line.material.color);
      ghostLine.material.opacity = style.ghostLine;
      for (const beam of [this.axisBeams[axis], this.ghostAxisBeams[axis]]) {
        beam.visible = selected;
        beam.material.color.set(this.accentColor);
      }
      for (const index of [2 * axis, 2 * axis + 1]) {
        const handle = this.handles[index];
        let scale = style.scale;
        if (!locked && hovered && target.sign === handle.userData.probeSign) scale = 1.25;
        handle.material.color.copy(line.material.color);
        handle.material.opacity = style.handle;
        handle.scale.setScalar(scale);
        const ghostHandle = this.ghostHandles[index];
        ghostHandle.material.color.copy(line.material.color);
        ghostHandle.material.opacity = style.ghostHandle;
        ghostHandle.scale.setScalar(scale);
        for (const cone of [this.axisCones[index], this.ghostAxisCones[index]]) {
          cone.visible = selected;
          cone.material.color.set(this.accentColor);
        }
      }
    });
    const centerHovered = target?.kind === 'center-sphere' || hoveredAxis === this.selectedAxis;
    let haloScale = 1;
    if (locked) {
      this.rings[0].material.opacity = centerHovered ? 0.98 : 0.82;
      this.ghostRings[0].material.opacity = centerHovered ? 0.36 : 0.26;
      this.halo.material.opacity = centerHovered ? 0.52 : 0.36;
      haloScale = centerHovered ? 1.24 : 1.12;
    } else {
      this.rings[0].material.opacity = 0.62;
      this.ghostRings[0].material.opacity = 0.2;
      this.halo.material.opacity = 0.26;
    }
    this.halo.scale.setScalar(haloScale);
    this.ghostHalo.scale.setScalar(haloScale);
  }

  _axisStyle(selected, hovered) {
    if (selected) {
      const scale = hovered ? 1.38 : 1.28;
      return { line: 0.98, ghostLine: 0.36, handle: 1, ghostHandle: 0.36, scale };
    }
    if (this.selectedAxis !== null) {
      if (hovered) {
        return { line: 0.72, ghostLine: 0.26, handle: 0.88, ghostHandle: 0.3, scale: 1.12 };
      }
      return { line: 0.2, ghostLine: 0.08, handle: 0.32, ghostHandle: 0.1, scale: 0.85 };
    }
    if (hovered) {
      const scale = this.hoverTarget.kind === 'axis-line' ? 1.12 : 1;
      return { line: 0.92, ghostLine: 0.32, handle: 0.95, ghostHandle: 0.36, scale };
    }
    return { line: this.theme.opacity, ghostLine: 0.18, handle: 1, ghostHandle: 0.28, scale: 1 };
  }

  get cursor() {
    if (this.previewPoint) return 'grabbing';
    if (isProbeAxisTarget(this.hoverTarget)) {
      return this.hoverTarget.axis === this.selectedAxis ? 'grab' : 'pointer';
    }
    if (this.selectedAxis !== null && this.hoverTarget?.kind === 'center-sphere') return 'grab';
    return '';
  }

  pickTarget(raycaster) {
    if (!this.group.visible) return null;
    const handle = this.pickHandle(raycaster);
    if (handle) return { kind: 'axis-handle', ...handle };
    const [center] = raycaster.intersectObject(this.centerHit, false);
    if (center) return { kind: 'center-sphere', point: center.point };
    const [shaft] = raycaster.intersectObjects(this.axisHitMeshes, false);
    if (!shaft) return null;
    return { kind: 'axis-line', axis: shaft.object.userData.probeAxis, point: shaft.point };
  }

  pickHandle(raycaster) {
    if (!this.group.visible) return null;
    this.group.updateWorldMatrix(true, true);
    const hits = raycaster.intersectObjects(this.hitMeshes, false);
    const hit = hits.find(entry => entry.object.userData.probeAxis === this.selectedAxis) ?? hits[0];
    if (!hit) return null;
    const { probeAxis: axis, probeSign: sign } = hit.object.userData;
    return { axis, sign, point: hit.point };
  }

  projectDragOnAxis(raycaster, axis, anchorPoint, bounds) {
    const anchor = vector(anchorPoint);
    const { origin, direction } = raycaster.ray;
    const offset = origin.clone().sub(anchor);
    const along = direction.getComponent(axis);
    // Minimize separation perpendicular to the axis. End-on rays give no drag information.
    const denominator = direction.lengthSq() - along * along;
    const result = anchor.toArray();
    if (denominator > 1e-10) {
      const distance = (along * offset.getComponent(axis) - direction.dot(offset)) / denominator;
      result[axis] = origin.getComponent(axis) + along * Math.max(0, distance);
    }
    // The drag controller needs the unclamped endpoint projection to preserve the grab offset.
    if (bounds) {
      result[axis] = THREE.MathUtils.clamp(
        result[axis], component(bounds.min, axis), component(bounds.max, axis),
      );
    }
    return result;
  }

  projectDragOnViewPlane(raycaster, anchorPoint, cameraDirection, bounds) {
    const anchor = vector(anchorPoint);
    const normal = vector(cameraDirection).normalize();
    const { ray } = raycaster;
    if (Math.abs(normal.dot(ray.direction)) < 1e-10) return clampPoint(anchor, bounds);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, anchor);
    const point = ray.intersectPlane(plane, new THREE.Vector3());
    return clampPoint(point ?? anchor, bounds);
  }

  dispose() {
    this.setActive(false);
    this.group.removeFromParent();
    const geometries = new Set();
    const materials = new Set();
    this.group.traverse(child => {
      if (child.geometry) geometries.add(child.geometry);
      if (child.material) materials.add(child.material);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    this.ghostGroup.clear();
    this.previewGroup.clear();
    this.group.clear();
  }
}
