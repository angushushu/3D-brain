import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  computeEnvelopeSmoothedPositions,
  computeTaubinSmoothedPositions,
  createSmoothGlassShellPositions,
} from '../src/envelope-smooth.js';
import { meshConcavity } from '../src/mesh-concavity.js';
import { decodeSurfaceTemplate } from '../src/surface-data.js';

function axisBounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[index + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return { min, max };
}

function findComponents(vertexCount, indices) {
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 1) parent[i] = i;
  const find = (node) => {
    let root = node;
    while (parent[root] !== root) root = parent[root];
    let cur = node;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  for (let f = 0; f < indices.length; f += 3) {
    const a = find(indices[f]);
    const b = find(indices[f + 1]);
    const c = find(indices[f + 2]);
    if (a !== b) parent[b] = a;
    if (a !== c) parent[c] = a;
  }
  const map = new Map();
  for (let v = 0; v < vertexCount; v += 1) {
    const root = find(v);
    if (!map.has(root)) map.set(root, []);
    map.get(root).push(v);
  }
  return [...map.values()];
}

function componentMetrics(positions, vertices) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const centroid = [0, 0, 0];
  for (const v of vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[v * 3 + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
      centroid[axis] += value / vertices.length;
    }
  }
  return { min, max, centroid };
}

test('computeEnvelopeSmoothedPositions smooths each component independently without centroid drift', () => {
  const bytes = readFileSync(new URL('../public/surface/mni152-glass-brain.bin.gz', import.meta.url));
  const { positions, indices } = decodeSurfaceTemplate(bytes);
  const rawConcavity = meshConcavity(positions, indices);
  const smoothed = computeEnvelopeSmoothedPositions(positions, indices, 30, 0.5);
  const smoothConcavity = meshConcavity(smoothed, indices);

  assert.equal(smoothed.length, positions.length);
  assert.ok(smoothed.every(Number.isFinite));

  const meanRaw = rawConcavity.reduce((sum, value) => sum + value, 0) / rawConcavity.length;
  const meanSmooth = smoothConcavity.reduce((sum, value) => sum + value, 0) / smoothConcavity.length;
  assert.ok(meanRaw > 18, `expected gyral concavity > 18, got ${meanRaw}`);
  assert.ok(meanSmooth < meanRaw * 0.45, `expected smoothed concavity << raw, got ${meanSmooth}`);

  // Every component centroid must stay anchored within 0.05 mm of its original centroid.
  const components = findComponents(positions.length / 3, indices);
  assert.equal(components.length, 3);
  for (const verts of components) {
    const rawStats = componentMetrics(positions, verts);
    const smoothStats = componentMetrics(smoothed, verts);
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(
        Math.abs(smoothStats.centroid[axis] - rawStats.centroid[axis]) < 0.05,
        `component centroid drifted on axis ${axis}`,
      );
    }
  }
});

test('createSmoothGlassShellPositions preserves cerebellum/brainstem anatomy, pins cortical midline, and caches', () => {
  const bytes = readFileSync(new URL('../public/surface/mni152-glass-brain.bin.gz', import.meta.url));
  const { positions, indices } = decodeSurfaceTemplate(bytes);
  const components = findComponents(positions.length / 3, indices);
  assert.equal(components.length, 3);

  const calibrated = createSmoothGlassShellPositions(positions, indices);
  const cached = createSmoothGlassShellPositions(positions, indices);
  assert.notEqual(calibrated, cached, 'cache must return a defensive copy');
  assert.deepEqual(calibrated, cached);

  // Mutating the returned copy must not corrupt subsequent cache lookups.
  calibrated[0] = 9999;
  const afterMutate = createSmoothGlassShellPositions(positions, indices);
  assert.equal(afterMutate[0], cached[0]);

  // Different topology for the same positions must not hit the wrong cache entry.
  const altIndices = new Uint32Array(indices);
  const altResult = createSmoothGlassShellPositions(positions, altIndices);
  assert.deepEqual(altResult, cached);

  const taubin = computeTaubinSmoothedPositions(positions, indices, 4);
  assert.equal(taubin.length, positions.length);

  for (const verts of components) {
    const rawStats = componentMetrics(positions, verts);
    const smoothStats = componentMetrics(afterMutate, verts);
    let meanDisp = 0;
    for (const v of verts) {
      const dx = afterMutate[v * 3] - positions[v * 3];
      const dy = afterMutate[v * 3 + 1] - positions[v * 3 + 1];
      const dz = afterMutate[v * 3 + 2] - positions[v * 3 + 2];
      meanDisp += Math.hypot(dx, dy, dz) / verts.length;
    }

    if (verts.length < 8000) {
      // Infratentorial cerebellum + brainstem must stay tightly faithful to anatomy (< 0.5 mm mean disp).
      assert.ok(meanDisp < 0.5, `infratentorial mean displacement too high: ${meanDisp.toFixed(2)} mm`);
      assert.ok(
        Math.abs(smoothStats.centroid[0] - rawStats.centroid[0]) < 0.1 &&
        Math.abs(smoothStats.centroid[1] - rawStats.centroid[1]) < 0.1 &&
        Math.abs(smoothStats.centroid[2] - rawStats.centroid[2]) < 0.1,
        'infratentorial centroid must stay anchored',
      );
      const rawWidth = rawStats.max[0] - rawStats.min[0];
      const smoothWidth = smoothStats.max[0] - smoothStats.min[0];
      assert.ok(
        Math.abs(smoothWidth - rawWidth) < 1.5,
        `cerebellum width must not bloat (${rawWidth.toFixed(1)} -> ${smoothWidth.toFixed(1)})`,
      );
    } else {
      // Cerebral hemispheres: smooth envelope while pinning medial wall and keeping bounds accurate.
      assert.ok(meanDisp < 6.0, `cortical hemisphere displacement too high: ${meanDisp.toFixed(2)} mm`);
      if (rawStats.centroid[0] < -10) {
        assert.ok(
          Math.abs(smoothStats.max[0] - rawStats.max[0]) < 0.05,
          `left hemisphere medial wall drifted: ${rawStats.max[0]} -> ${smoothStats.max[0]}`,
        );
      } else if (rawStats.centroid[0] > 10) {
        assert.ok(
          Math.abs(smoothStats.min[0] - rawStats.min[0]) < 0.05,
          `right hemisphere medial wall drifted: ${rawStats.min[0]} -> ${smoothStats.min[0]}`,
        );
      }
      const nearMidlineDx = [];
      for (const v of verts) {
        const rawX = positions[v * 3];
        if (Math.abs(rawX) < 5) {
          nearMidlineDx.push(Math.abs(afterMutate[v * 3] - rawX));
        }
      }
      nearMidlineDx.sort((left, right) => left - right);
      const medianDx = nearMidlineDx[Math.floor(nearMidlineDx.length / 2)];
      const maxDx = nearMidlineDx.at(-1);
      assert.ok(medianDx < 0.6, `near-midline median X disp too high: ${medianDx.toFixed(2)} mm`);
      assert.ok(maxDx < 2.5, `near-midline max X disp too high: ${maxDx.toFixed(2)} mm`);
      for (let axis = 0; axis < 3; axis += 1) {
        assert.ok(
          rawStats.min[axis] - smoothStats.min[axis] < 2.0,
          `cortical axis ${axis} min overshoot too large`,
        );
        assert.ok(
          smoothStats.max[axis] - rawStats.max[axis] < 2.0,
          `cortical axis ${axis} max overshoot too large`,
        );
      }
    }
  }

  const rawBounds = axisBounds(positions);
  const smoothBounds = axisBounds(afterMutate);
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(rawBounds.min[axis] - smoothBounds.min[axis] < 2.0);
    assert.ok(smoothBounds.max[axis] - rawBounds.max[axis] < 2.0);
  }
});
