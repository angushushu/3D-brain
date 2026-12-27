import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createBrowserAnalysisClient } from '../src/browser-analysis-client.js';
import {
  analyzeCoordinateSphere,
  parseNeurostoreBib,
  parseNeurostoreIndex,
  parseYeoReferenceNifti,
} from '../src/browser-analysis-core.js';

const decoderDir = new URL('../public/analysis/decoder/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', decoderDir), 'utf8'));
const hippocampus = [-24, -18, -16];
const broca = [-48, 16, 18];
const identityMatrix = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

async function decompress(key) {
  return gunzipSync(await readFile(new URL(manifest.files[key].file, decoderDir)));
}

const index = parseNeurostoreIndex(await decompress('index'));
const bib = parseNeurostoreBib(JSON.parse(await decompress('bib')), index.studyCount);
const yeo7 = parseYeoReferenceNifti(await decompress('yeo7'));
const yeo17 = parseYeoReferenceNifti(await decompress('yeo17'));

function decode(xyz, radiusMm, options = {}) {
  return analyzeCoordinateSphere({ xyz, radiusMm, index, manifest, bib, yeo7, yeo17, ...options });
}

function checkRankings(functional, expected) {
  assert.equal(functional.status, 'ok');
  assert.equal(functional.lowPower, false);
  assert.equal(functional.backgroundStudies, 17977);
  assert.equal(functional.rankings.length, 41);
  const significant = functional.rankings.filter(row => row.positive_q_below_alpha_both_tests);
  assert.deepEqual(significant.map(row => row.concept_name), expected);
  assert.equal(functional.significantCount, significant.length);
  for (const row of functional.rankings) {
    assert.equal(row.roi_term_studies + row.roi_nonterm_studies, functional.roiStudies);
    assert.equal(
      row.background_term_studies + row.background_nonterm_studies,
      functional.backgroundStudies - functional.roiStudies
    );
    assert.equal(
      row.positive_q_below_alpha_both_tests,
      row.z_association_raw > 0 &&
      row.q_association_bh < functional.alpha &&
      row.q_fisher_bh < functional.alpha
    );
    assert.ok(row.supporting_examples.length <= 3);
  }
  assert.equal(functional.rankings[0].supporting_examples.length, 3);
}

test('hippocampus retains unmapped subcortical voxels and study-level memory evidence', () => {
  const result = decode(hippocampus);
  const { functional, networks } = result;
  assert.equal(result.kind, '3d-brain-coordinate-sphere');
  assert.equal(result.schema_version, 1);
  assert.equal(result.radiusMm, 6);
  assert.deepEqual(result.xyz, hippocampus);
  assert.equal(result.provenance.database_version, '2026-11');
  assert.equal(functional.roiStudies, 530);
  assert.equal(functional.coordHits, 639);
  checkRankings(functional, [
    'episodic memory', 'encoding', 'memory retrieval', 'semantic memory', 'familiarity',
  ]);

  // Independent Pearson determinant and exact hypergeometric sums for [[49,481],[397,17050]].
  const top = functional.rankings[0];
  assert.equal(top.roi_term_studies, 49);
  assert.equal(top.background_term_studies, 397);
  assert.ok(Math.abs(top.p_association_raw / 2.9100322591146006e-24 - 1) < 1e-12);
  assert.ok(Math.abs(top.p_fisher_two_sided / 1.792991933631685e-15 - 1) < 1e-8);
  assert.equal(top.q_association_bh, top.p_association_raw * 41);
  assert.equal(top.q_fisher_bh, top.p_fisher_two_sided * 41);
  assert.equal(top.odds_ratio_haldane_anscombe, (49.5 * 17050.5) / (481.5 * 397.5));
  assert.deepEqual(functional.topStudies.map(study => study.study_id), [
    'RUy6QmLJt9Pr', 'SYK7RPQk8GJM', 'zS7AY57kAp59', 'qgjR3EWUv2kH', 'qs8KW9t6Fxc9',
  ]);
  for (const study of functional.topStudies) {
    assert.equal(new URL(study.url).protocol, 'https:');
    assert.ok(study.title && study.url_type && study.matchedConcepts.length);
  }
  for (const [key, id] of [['yeo7', 7], ['yeo17', 15]]) {
    const network = networks[key];
    assert.equal(network.totalVoxels, 925);
    assert.equal(network.centerNetwork, null);
    assert.equal(network.unmappedFraction, 924 / 925);
    assert.equal(network.overlaps.length, 1);
    assert.equal(network.overlaps[0].id, id);
    assert.equal(network.overlaps[0].fraction, 1 / 925);
  }
});

test('left IFG has language and semantic associations with full-sphere Yeo coverage', () => {
  const { functional, networks } = decode(broca, 6, { networkVolumes: { yeo7, yeo17 } });
  assert.equal(functional.roiStudies, 678);
  assert.equal(functional.coordHits, 812);
  checkRankings(functional, [
    'syntactic processing', 'semantic processing', 'phonological processing',
    'language processing', 'auditory perception',
  ]);
  const counts = network => network.overlaps.map(row => [row.id, row.voxels]);
  assert.deepEqual(counts(networks.yeo7), [[6, 341], [7, 309]]);
  assert.deepEqual(counts(networks.yeo17), [[17, 435], [12, 215]]);
  for (const network of Object.values(networks)) {
    assert.equal(network.totalVoxels, 925);
    assert.equal(network.coveredFraction, 650 / 925);
    assert.equal(network.unmappedVoxels, 275);
    for (const row of network.overlaps) assert.equal(row.fraction, row.voxels / 925);
  }
});

test('out-of-brain peaks in the original corpus are distinct from zero hits', () => {
  // Raw study 149 has (93,93,93), (96,96,96), (98,98,98). Study 14454 has (95,100,97).
  const outlier = decode([95, 95, 95], 6);
  assert.equal(outlier.functional.roiStudies, 2);
  assert.equal(outlier.functional.coordHits, 4);
  assert.equal(outlier.functional.status, 'ok');
  assert.equal(outlier.functional.lowPower, true);
  assert.equal(outlier.functional.significantCount, 0);
  for (const result of [outlier, decode([95, 95, -95]), decode([500, 500, 500])]) {
    for (const network of Object.values(result.networks)) {
      assert.equal(network.unmappedFraction, 1);
      assert.equal(network.coveredFraction, 0);
      assert.equal(network.centerLabelId, 0);
      assert.equal(network.centerNetwork, null);
      assert.deepEqual(network.overlaps, []);
    }
    if (result === outlier) continue;
    assert.equal(result.functional.status, 'no_roi_studies');
    assert.equal(result.functional.roiStudies, 0);
    assert.equal(result.functional.lowPower, true);
    assert.deepEqual(result.functional.rankings, []);
    assert.deepEqual(result.functional.topStudies, []);
  }
});

test('low power switches at 15 studies and larger spheres include smaller ones', () => {
  const sparse = decode(hippocampus, 1).functional;
  const threshold = decode(hippocampus, 1.5).functional;
  assert.equal(sparse.roiStudies, 7);
  assert.equal(sparse.lowPower, true);
  assert.equal(threshold.roiStudies, 15);
  assert.equal(threshold.lowPower, false);
  const results = [4, 6, 10].map(radius => decode(hippocampus, radius).functional);
  for (const field of ['roiStudies', 'coordHits']) {
    assert.ok(results[0][field] <= results[1][field] && results[1][field] <= results[2][field]);
  }
});

test('Int8 and Float64 hits include the boundary and deduplicate across words', () => {
  const studyCount = 33;
  const synthetic = {
    studyCount,
    bitsetWords: 2,
    countsI8: new Uint16Array(studyCount).fill(1),
    xI8: new Int8Array(studyCount).fill(1),
    yI8: new Int8Array(studyCount),
    zI8: new Int8Array(studyCount),
    f64CoordCount: 3,
    studyIdxF64: [0, 31, 32],
    xyzF64: [0.5, 0, 0, 0.5, 0.5, 0, 1.00000001, 0, 0],
  };
  const { functional } = analyzeCoordinateSphere({
    xyz: [0.5, 0, 0], radiusMm: 0.5, index: synthetic, manifest,
  });
  assert.equal(functional.roiStudies, 33);
  assert.equal(functional.coordHits, 35);
  assert.equal(functional.status, 'no_unselected_studies');
  assert.deepEqual(functional.rankings, []);
});

test('edge sampling counts off-grid and invalid labels, resolves ties and rounds to even', () => {
  const volume = {
    dims: [2, 2, 2],
    affine: identityMatrix,
    inverseAffine: identityMatrix,
    data: Uint8Array.of(2, 1, 255, 0, 0, 0, 0, 0),
  };
  const options = { networkVolumes: { yeo7: volume }, schemes: ['unknown', 'yeo17', 'yeo7'] };
  const { networks } = decode([0, 0, 0], 1, options);
  assert.deepEqual(Object.keys(networks), ['yeo7']);
  const network = networks.yeo7;
  assert.equal(network.totalVoxels, 7);
  assert.equal(network.coveredVoxels, 2);
  assert.equal(network.unmappedVoxels, 5);
  assert.equal(network.unmappedFraction, 5 / 7);
  assert.deepEqual(network.overlaps.map(row => row.id), [1, 2]);
  const tiny = decode([0.5, 0, 0], 0.1, options).networks.yeo7;
  assert.equal(tiny.centerLabelId, 2);
  assert.equal(tiny.centerNetwork.name_en, 'Somatomotor');
  assert.equal(tiny.totalVoxels, 0);
  assert.equal(tiny.unmappedFraction, 1);
});

test('a sheared grid is sampled in world millimetres with the full sphere denominator', () => {
  const volume = {
    dims: [13, 13, 13],
    affine: [
      1, 1, 0, -12,
      0, 1, 0, -6,
      0, 0, 1, -6,
      0, 0, 0, 1,
    ],
    inverseAffine: [
      1, -1, 0, 6,
      0, 1, 0, 6,
      0, 0, 1, 6,
      0, 0, 0, 1,
    ],
    data: new Uint8Array(13 ** 3).fill(1),
  };
  const { networks } = decode([0, 0, 0], 3, {
    networkVolumes: { yeo17: volume }, schemes: ['yeo17'], bib: null,
  });
  // This integer shear bijectively maps the voxel lattice to the 1 mm world lattice.
  assert.equal(networks.yeo17.totalVoxels, 123);
  assert.equal(networks.yeo17.coveredVoxels, 123);
});

test('validates finite coordinates and a radius in (0, 30]', () => {
  for (const xyz of [null, [], Array(3), [1, 2], [1, 2, 3, 4], [1, NaN, 3], [1, '2', 3]]) {
    assert.throws(() => decode(xyz), /xyz/);
  }
  for (const radiusMm of [0, -1, NaN, Infinity, 30.01, '6', null]) {
    assert.throws(() => decode(broca, radiusMm), /radiusMm/);
  }
  assert.equal(decode([500, 500, 500], 30).radiusMm, 30);
});

test('warm median latency stays below 50 ms with both real 1 mm templates', context => {
  decode(hippocampus);
  const timings = Array.from({ length: 5 }, () => {
    const start = performance.now();
    const result = decode(hippocampus);
    const duration = performance.now() - start;
    assert.ok(result.elapsedMs >= 0 && result.elapsedMs <= duration);
    return duration;
  });
  const median = [...timings].sort((left, right) => left - right)[2];
  const samples = timings.map(ms => ms.toFixed(3)).join(', ');
  context.diagnostic(`Warm calls (ms): ${samples}. Median ${median.toFixed(3)}`);
  assert.ok(median < 50);
});

test('client validates inputs, forwards progress and cancels only the aborted job', async () => {
  const messages = [];
  const progress = [];
  let worker;
  class MockWorker {
    constructor() {
      worker = this;
    }

    postMessage(message) {
      messages.push(message);
    }

    terminate() {}
  }
  const client = createBrowserAnalysisClient({
    location: new URL('https://example.test/'),
    workerSource: 'mock',
    WorkerCtor: MockWorker,
  });
  const controller = new AbortController();
  await assert.rejects(client.decodeSphere({ xyz: [0, Infinity, 0] }), /xyz/);
  await assert.rejects(client.decodeSphere({ xyz: broca, radiusMm: 0 }), /radiusMm/);
  const aborted = client.preloadSphere({ signal: AbortSignal.abort() });
  await assert.rejects(aborted, { name: 'AbortError' });
  assert.equal(messages.length, 0);

  const preload = client.preloadSphere({ onProgress: event => progress.push(event) });
  const first = client.decodeSphere({ xyz: broca }, { signal: controller.signal });
  const second = client.decodeSphere({ xyz: hippocampus, radiusMm: 4, schemes: ['yeo17'] });
  const [load, previous, current] = messages;
  assert.equal(load.type, 'preloadSphere');
  assert.equal(previous.type, 'decodeSphere');
  assert.deepEqual(previous.xyz, broca);
  assert.equal(previous.radiusMm, 6);
  assert.deepEqual(previous.schemes, ['yeo7', 'yeo17']);
  assert.equal(current.radiusMm, 4);
  assert.deepEqual(current.schemes, ['yeo17']);
  assert.equal(current.baseUrl, 'https://example.test/analysis/decoder/');
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(messages.at(-1), { type: 'cancel', id: previous.id });
  const post = data => worker.onmessage({ data });
  post({ id: load.id, type: 'progress', progress: { phase: 'download' } });
  post({ id: previous.id, type: 'result', result: { stale: true } });
  post({ id: current.id, type: 'result', result: { radiusMm: 4 } });
  post({ id: load.id, type: 'result', result: { ready: true } });
  assert.deepEqual(await preload, { ready: true });
  assert.deepEqual(await second, { radiusMm: 4 });
  assert.deepEqual(progress, [{ phase: 'download' }]);
  client.dispose();
});

async function setupWorker(context, scenario, failOnce = null) {
  const requests = [];
  const replies = [];
  const originalSelf = globalThis.self;
  globalThis.self = {
    crypto: globalThis.crypto,
    postMessage: message => replies.push(message),
  };
  context.after(() => {
    if (originalSelf === undefined) delete globalThis.self;
    else globalThis.self = originalSelf;
  });
  context.mock.method(globalThis, 'fetch', async url => {
    const file = new URL(url).pathname.split('/').at(-1);
    requests.push(file);
    if (file === failOnce) {
      failOnce = null;
      return new Response(null, { status: 503 });
    }
    return new Response(await readFile(new URL(file, decoderDir)));
  });
  await import(`../src/analysis-worker.js?${scenario}`);
  const send = async (type, id, options = {}) => {
    const data = { type, id, baseUrl: 'https://example.test/', ...options };
    await globalThis.self.onmessage({ data });
    return replies.find(message => message.id === id && message.type !== 'progress');
  };
  return { send, requests, replies };
}

const smallAtlas = {
  identity: { region_ids: [1] },
  volume: {
    dims: [1, 1, 1],
    affine: identityMatrix,
    inverseAffine: identityMatrix,
    data: Uint8Array.of(1),
    voxelVolume: 1,
  },
};

test('worker shares four assets across sphere jobs, then loads the remaining six', async t => {
  const { send, requests, replies } = await setupWorker(t, 'upgrade');
  const preload = send('preloadSphere', 1);
  const decodeJob = send('decodeSphere', 2, { xyz: hippocampus });
  const cancelled = send('decodeSphere', 3, { xyz: broca });
  await send('cancel', 3);
  assert.equal((await cancelled).type, 'cancelled');
  assert.deepEqual((await preload).result, { ready: true, profile: manifest.profile });
  assert.equal((await decodeJob).result.functional.roiStudies, 530);
  assert.ok(!replies.some(message => message.id === 3 && message.type === 'result'));
  const files = ['index', 'bib', 'yeo7', 'yeo17'].map(key => manifest.files[key].file);
  assert.deepEqual([...requests].sort(), ['manifest.json', ...files].sort());
  const analysis = await send('analyze', 4, smallAtlas);
  assert.equal(analysis.type, 'result', analysis.message);
  assert.equal(Object.keys(analysis.result.network.references).length, 8);
  const subset = await send('decodeSphere', 5, { xyz: broca, schemes: ['yeo17', 'shen8'] });
  assert.deepEqual(Object.keys(subset.result.networks), ['yeo17', 'shen8']);
  assert.equal(requests.length, 11);
  assert.equal(new Set(requests).size, requests.length);
});

test('concurrent cold full analysis and sphere jobs fetch each file exactly once', async t => {
  const { send, requests } = await setupWorker(t, 'parallel');
  const jobs = await Promise.all([
    send('profile', 1),
    send('analyze', 2, smallAtlas),
    send('preloadSphere', 3),
    send('decodeSphere', 4, { xyz: broca }),
  ]);
  assert.deepEqual(jobs[0].profile, manifest.profile);
  for (const job of jobs.slice(1)) assert.equal(job.type, 'result', job.message);
  assert.equal(jobs[3].result.functional.roiStudies, 678);
  const files = Object.values(manifest.files).map(meta => meta.file);
  assert.deepEqual(requests.sort(), ['manifest.json', ...files].sort());
});

test('a failed asset can retry without discarding the other downloads', async t => {
  const file = manifest.files.yeo17.file;
  const { send, requests } = await setupWorker(t, 'retry', file);
  const failed = await send('preloadSphere', 1);
  assert.equal(failed.type, 'error');
  assert.match(failed.message, /503/);
  const result = await send('decodeSphere', 2, { xyz: broca });
  assert.equal(result.type, 'result', result.message);
  assert.equal(requests.filter(name => name === file).length, 2);
  assert.equal(requests.length, 6);
});
