/**
 * Per-component topology-aware smoothing for the MNI152 glass-brain shell.
 *
 * Smooths each connected shell around its own local centroid:
 *   - Cerebral hemispheres receive vertex-density-scaled BrainNet-style Laplacian
 *     envelope smoothing (matching fsLR-32k calibration) with local per-hemisphere
 *     bounds calibration that pins the medial wall to its MNI152 position.
 *   - The infratentorial cerebellum + brainstem shell receives only gentle
 *     non-shrinking Taubin smoothing so the pons, medulla, vermis, and bilateral
 *     cerebellar hemispheres remain anatomically crisp without ballooning.
 */

const smoothedShellCache = new WeakMap();

const REFERENCE_HEMI_VERTICES = 32492;
const MIN_CORTICAL_ITERATIONS = 18;
const INFRATENTORIAL_MAX_VERTICES = 8000;
const INFRATENTORIAL_MAX_Z_MM = 25;
const HEMISPHERE_LATERAL_CENTER_MM = 10;

// Coordinates are centered before summing signed tetrahedra so distant template
// origins cannot introduce floating-point cancellation.
function signedVolume(points, indices) {
  let sum = 0;
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const crossX = points[b + 1] * points[c + 2] - points[b + 2] * points[c + 1];
    const crossY = points[b + 2] * points[c] - points[b] * points[c + 2];
    const crossZ = points[b] * points[c + 1] - points[b + 1] * points[c];
    sum += points[a] * crossX + points[a + 1] * crossY + points[a + 2] * crossZ;
  }
  return sum / 6;
}

function laplacianPass(source, target, neighbors, weight) {
  for (let vertex = 0; vertex < neighbors.length; vertex += 1) {
    const adjacent = neighbors[vertex];
    const start = vertex * 3;
    if (adjacent.size === 0) {
      target[start] = source[start];
      target[start + 1] = source[start + 1];
      target[start + 2] = source[start + 2];
      continue;
    }
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (const offset of adjacent) {
      sumX += source[offset];
      sumY += source[offset + 1];
      sumZ += source[offset + 2];
    }
    const invDegree = 1 / adjacent.size;
    target[start] = source[start] + weight * (sumX * invDegree - source[start]);
    target[start + 1] = source[start + 1] + weight * (sumY * invDegree - source[start + 1]);
    target[start + 2] = source[start + 2] + weight * (sumZ * invDegree - source[start + 2]);
  }
}

function computeAxisBounds(positions) {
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

function splitConnectedComponents(vertexCount, indices) {
  const parent = new Int32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    parent[vertex] = vertex;
  }

  function findRoot(node) {
    let root = node;
    while (parent[root] !== root) {
      root = parent[root];
    }
    let current = node;
    while (parent[current] !== root) {
      const next = parent[current];
      parent[current] = root;
      current = next;
    }
    return root;
  }

  function union(left, right) {
    const rootLeft = findRoot(left);
    const rootRight = findRoot(right);
    if (rootLeft !== rootRight) {
      parent[rootRight] = rootLeft;
    }
  }

  for (let face = 0; face < indices.length; face += 3) {
    const v0 = indices[face];
    const v1 = indices[face + 1];
    const v2 = indices[face + 2];
    if (
      v0 >= vertexCount ||
      v1 >= vertexCount ||
      v2 >= vertexCount ||
      v0 === v1 ||
      v1 === v2 ||
      v2 === v0
    ) {
      continue;
    }
    union(v0, v1);
    union(v1, v2);
  }

  const componentMap = new Map();
  for (let face = 0; face < indices.length; face += 3) {
    const v0 = indices[face];
    const v1 = indices[face + 1];
    const v2 = indices[face + 2];
    if (
      v0 >= vertexCount ||
      v1 >= vertexCount ||
      v2 >= vertexCount ||
      v0 === v1 ||
      v1 === v2 ||
      v2 === v0
    ) {
      continue;
    }
    const root = findRoot(v0);
    let entry = componentMap.get(root);
    if (!entry) {
      entry = {
        localIndexByGlobal: new Map(),
        globalVertices: [],
        localIndices: [],
      };
      componentMap.set(root, entry);
    }
    const triangle = [v0, v1, v2];
    for (const vertex of triangle) {
      let localIndex = entry.localIndexByGlobal.get(vertex);
      if (localIndex === undefined) {
        localIndex = entry.globalVertices.length;
        entry.localIndexByGlobal.set(vertex, localIndex);
        entry.globalVertices.push(vertex);
      }
      entry.localIndices.push(localIndex);
    }
  }

  return [...componentMap.values()].map((entry) => ({
    globalVertices: Uint32Array.from(entry.globalVertices),
    localIndices: Uint32Array.from(entry.localIndices),
  }));
}

function extractComponentPositions(positions, globalVertices) {
  const localPositions = new Float32Array(globalVertices.length * 3);
  for (let local = 0; local < globalVertices.length; local += 1) {
    const src = globalVertices[local] * 3;
    const dst = local * 3;
    localPositions[dst] = positions[src];
    localPositions[dst + 1] = positions[src + 1];
    localPositions[dst + 2] = positions[src + 2];
  }
  return localPositions;
}

function scatterComponentPositions(target, globalVertices, localPositions) {
  for (let local = 0; local < globalVertices.length; local += 1) {
    const src = local * 3;
    const dst = globalVertices[local] * 3;
    target[dst] = localPositions[src];
    target[dst + 1] = localPositions[src + 1];
    target[dst + 2] = localPositions[src + 2];
  }
}

function buildComponentTopology(vertexCount, indices) {
  const seenFaces = new Set();
  const uniqueIndices = [];
  const edgeCounts = new Map();
  const neighbors = Array.from({ length: vertexCount }, () => new Set());

  for (let face = 0; face < indices.length; face += 3) {
    const v0 = indices[face];
    const v1 = indices[face + 1];
    const v2 = indices[face + 2];
    const sorted = [v0, v1, v2].sort((left, right) => left - right);
    const faceKey = (sorted[0] * vertexCount + sorted[1]) * vertexCount + sorted[2];
    if (sorted[0] === sorted[1] || sorted[1] === sorted[2] || seenFaces.has(faceKey)) {
      continue;
    }
    seenFaces.add(faceKey);
    uniqueIndices.push(v0, v1, v2);
    const triangle = [v0, v1, v2];
    for (let edge = 0; edge < 3; edge += 1) {
      const first = triangle[edge];
      const second = triangle[(edge + 1) % 3];
      const low = Math.min(first, second);
      const high = Math.max(first, second);
      const edgeKey = low * vertexCount + high;
      edgeCounts.set(edgeKey, (edgeCounts.get(edgeKey) ?? 0) + 1);
      neighbors[first].add(second * 3);
      neighbors[second].add(first * 3);
    }
  }

  const isClosed = seenFaces.size > 0 && [...edgeCounts.values()].every((uses) => uses === 2);
  return { uniqueIndices, neighbors, isClosed };
}

function smoothComponentEnvelope(localPositions, localIndices, iterations, lambda) {
  const vertexCount = localPositions.length / 3;
  if (vertexCount === 0 || iterations <= 0) {
    return new Float32Array(localPositions);
  }
  const centroid = [0, 0, 0];
  for (let index = 0; index < localPositions.length; index += 1) {
    centroid[index % 3] += localPositions[index] / vertexCount;
  }

  const { uniqueIndices, neighbors, isClosed } = buildComponentTopology(
    vertexCount,
    localIndices,
  );
  let points = Float64Array.from(
    localPositions,
    (value, index) => value - centroid[index % 3],
  );
  let scratch = points.slice();
  const originalVolume = isClosed ? signedVolume(points, uniqueIndices) : 0;
  let originalRadiusSq = 0;
  for (let index = 0; index < points.length; index += 1) {
    originalRadiusSq += points[index] * points[index];
  }

  for (let step = 0; step < iterations; step += 1) {
    laplacianPass(points, scratch, neighbors, lambda);
    const previous = points;
    points = scratch;
    scratch = previous;
  }

  // Correct centroid drift caused by uneven vertex degrees.
  const drift = [0, 0, 0];
  for (let index = 0; index < points.length; index += 1) {
    drift[index % 3] += points[index] / vertexCount;
  }
  for (let index = 0; index < points.length; index += 1) {
    points[index] -= drift[index % 3];
  }

  const smoothedVolume = isClosed ? signedVolume(points, uniqueIndices) : 0;
  let scale;
  if (
    Math.abs(originalVolume) > 1e-6 &&
    Math.abs(smoothedVolume) > 1e-6 &&
    Math.sign(originalVolume) === Math.sign(smoothedVolume)
  ) {
    scale = Math.cbrt(originalVolume / smoothedVolume);
  } else {
    let newRadiusSq = 0;
    for (let index = 0; index < points.length; index += 1) {
      newRadiusSq += points[index] * points[index];
    }
    if (newRadiusSq <= Number.EPSILON) {
      return new Float32Array(localPositions);
    }
    scale = Math.sqrt(originalRadiusSq / newRadiusSq);
  }

  return Float32Array.from(
    points,
    (value, index) => centroid[index % 3] + value * scale,
  );
}

function smoothComponentTaubin(localPositions, localIndices, iterations, lambda, mu) {
  const vertexCount = localPositions.length / 3;
  if (vertexCount === 0 || iterations <= 0) {
    return new Float32Array(localPositions);
  }
  const centroid = [0, 0, 0];
  for (let index = 0; index < localPositions.length; index += 1) {
    centroid[index % 3] += localPositions[index] / vertexCount;
  }
  const { neighbors } = buildComponentTopology(vertexCount, localIndices);
  let points = Float64Array.from(
    localPositions,
    (value, index) => value - centroid[index % 3],
  );
  let scratch = points.slice();

  for (let step = 0; step < iterations; step += 1) {
    laplacianPass(points, scratch, neighbors, lambda);
    let previous = points;
    points = scratch;
    scratch = previous;

    laplacianPass(points, scratch, neighbors, mu);
    previous = points;
    points = scratch;
    scratch = previous;
  }

  const drift = [0, 0, 0];
  for (let index = 0; index < points.length; index += 1) {
    drift[index % 3] += points[index] / vertexCount;
  }
  for (let index = 0; index < points.length; index += 1) {
    points[index] -= drift[index % 3];
  }

  return Float32Array.from(
    points,
    (value, index) => centroid[index % 3] + value,
  );
}

function calibrateCorticalBounds(smoothedLocal, rawLocal, rawBounds, clearance) {
  const smoothBounds = computeAxisBounds(smoothedLocal);
  const targetMin = [0, 0, 0];
  const targetMax = [0, 0, 0];
  const rawCenterX = 0.5 * (rawBounds.min[0] + rawBounds.max[0]);
  const marginRatio = Math.max(0, clearance - 1);

  for (let axis = 0; axis < 3; axis += 1) {
    const rawSpan = rawBounds.max[axis] - rawBounds.min[axis];
    if (axis === 0 && rawCenterX < -HEMISPHERE_LATERAL_CENTER_MM) {
      // Pin the medial wall of the left hemisphere so the midline fissure stays intact.
      targetMin[0] = rawBounds.min[0] - rawSpan * marginRatio;
      targetMax[0] = rawBounds.max[0];
    } else if (axis === 0 && rawCenterX > HEMISPHERE_LATERAL_CENTER_MM) {
      // Pin the medial wall of the right hemisphere so the midline fissure stays intact.
      targetMin[0] = rawBounds.min[0];
      targetMax[0] = rawBounds.max[0] + rawSpan * marginRatio;
    } else {
      const halfPad = rawSpan * marginRatio * 0.5;
      targetMin[axis] = rawBounds.min[axis] - halfPad;
      targetMax[axis] = rawBounds.max[axis] + halfPad;
    }
  }

  const calibrated = new Float32Array(smoothedLocal.length);
  for (let axis = 0; axis < 3; axis += 1) {
    const smoothSpan = smoothBounds.max[axis] - smoothBounds.min[axis];
    const targetSpan = targetMax[axis] - targetMin[axis];
    if (smoothSpan <= 1e-4 || targetSpan <= 1e-4) {
      for (let index = axis; index < smoothedLocal.length; index += 3) {
        calibrated[index] = smoothedLocal[index];
      }
      continue;
    }
    const scale = targetSpan / smoothSpan;
    const srcMin = smoothBounds.min[axis];
    const dstMin = targetMin[axis];
    for (let index = axis; index < smoothedLocal.length; index += 3) {
      calibrated[index] = dstMin + (smoothedLocal[index] - srcMin) * scale;
    }
  }

  // Smooth C1 medial-wall X damping keeps near-midline vertices tightly aligned to MNI152
  // and pins the exact medial extreme while preserving a crease-free lateral convexity.
  if (Math.abs(rawCenterX) > HEMISPHERE_LATERAL_CENTER_MM) {
    const isLeft = rawCenterX < 0;
    const medialLimit = isLeft ? rawBounds.max[0] : rawBounds.min[0];
    for (let index = 0; index < calibrated.length; index += 3) {
      const rawX = rawLocal[index];
      const distFromMedial = Math.max(0, isLeft ? medialLimit - rawX : rawX - medialLimit);
      if (distFromMedial >= 14) continue;
      const t = distFromMedial / 14;
      const blend = t * t * (3 - 2 * t);
      let nextX = rawX + (calibrated[index] - rawX) * blend;
      if (isLeft) nextX = Math.min(nextX, medialLimit);
      else nextX = Math.max(nextX, medialLimit);
      calibrated[index] = nextX;
    }
  }
  return calibrated;
}

export function computeEnvelopeSmoothedPositions(
  positions,
  indices,
  iterations = 96,
  lambda = 0.5,
) {
  if (!positions?.length || !indices?.length || iterations <= 0) {
    return new Float32Array(positions || []);
  }
  const vertexCount = positions.length / 3;
  const components = splitConnectedComponents(vertexCount, indices);
  const output = new Float32Array(positions);

  for (const component of components) {
    const localPositions = extractComponentPositions(positions, component.globalVertices);
    const smoothedLocal = smoothComponentEnvelope(
      localPositions,
      component.localIndices,
      iterations,
      lambda,
    );
    scatterComponentPositions(output, component.globalVertices, smoothedLocal);
  }
  return output;
}

export function computeTaubinSmoothedPositions(
  positions,
  indices,
  iterations = 6,
  lambda = 0.45,
  mu = -0.47,
) {
  if (!positions?.length || !indices?.length || iterations <= 0) {
    return new Float32Array(positions || []);
  }
  const vertexCount = positions.length / 3;
  const components = splitConnectedComponents(vertexCount, indices);
  const output = new Float32Array(positions);

  for (const component of components) {
    const localPositions = extractComponentPositions(positions, component.globalVertices);
    const smoothedLocal = smoothComponentTaubin(
      localPositions,
      component.localIndices,
      iterations,
      lambda,
      mu,
    );
    scatterComponentPositions(output, component.globalVertices, smoothedLocal);
  }
  return output;
}

/**
 * Produce a cached, per-component smooth MNI152 glass shell aligned to anatomy.
 */
export function createSmoothGlassShellPositions(
  positions,
  indices,
  {
    iterations = 96,
    lambda = 0.5,
    clearance = 1.008,
    infratentorialTaubinIterations = 4,
  } = {},
) {
  if (!positions?.length || !indices?.length) {
    return new Float32Array(positions || []);
  }
  const useDefaultCache =
    positions instanceof Float32Array &&
    indices instanceof Uint32Array &&
    iterations === 96 &&
    lambda === 0.5 &&
    clearance === 1.008 &&
    infratentorialTaubinIterations === 4;
  if (useDefaultCache) {
    const byIndices = smoothedShellCache.get(positions);
    const cached = byIndices?.get(indices);
    if (cached) return cached.slice();
  }

  const vertexCount = positions.length / 3;
  const components = splitConnectedComponents(vertexCount, indices);
  const calibrated = new Float32Array(positions);

  for (const component of components) {
    const localPositions = extractComponentPositions(positions, component.globalVertices);
    const rawBounds = computeAxisBounds(localPositions);
    const compVertexCount = component.globalVertices.length;
    const isInfratentorial =
      compVertexCount < INFRATENTORIAL_MAX_VERTICES &&
      rawBounds.max[2] <= INFRATENTORIAL_MAX_Z_MM;

    let finalLocal;
    if (isInfratentorial) {
      finalLocal = smoothComponentTaubin(
        localPositions,
        component.localIndices,
        infratentorialTaubinIterations,
        0.45,
        -0.47,
      );
    } else {
      const scaledIterations = Math.max(
        MIN_CORTICAL_ITERATIONS,
        Math.round(iterations * (compVertexCount / REFERENCE_HEMI_VERTICES)),
      );
      const smoothedLocal = smoothComponentEnvelope(
        localPositions,
        component.localIndices,
        scaledIterations,
        lambda,
      );
      finalLocal = calibrateCorticalBounds(smoothedLocal, localPositions, rawBounds, clearance);
    }
    scatterComponentPositions(calibrated, component.globalVertices, finalLocal);
  }

  if (useDefaultCache) {
    let byIndices = smoothedShellCache.get(positions);
    if (!byIndices) {
      byIndices = new WeakMap();
      smoothedShellCache.set(positions, byIndices);
    }
    byIndices.set(indices, calibrated);
    return calibrated.slice();
  }
  return calibrated;
}
