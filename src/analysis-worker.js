import { gunzipSync } from 'fflate';
import { buildVersionedAssetUrl, fetchVerifiedAssetBytes } from './verified-fetch.js';
import {
  analyzeCoordinateSphere,
  parseNeurostoreIndex,
  parseNeurostoreBib,
  parseYeoReferenceNifti,
  runBrowserAnalysis,
} from './browser-analysis-core.js';

const manifestPromises = new Map();
const partsBySignature = new Map();
const activeJobs = new Set();
const cancelledJobs = new Set();

async function sha256Hex(bytes) {
  if (!self.crypto?.subtle) return null;
  const digest = await self.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function gunzipBytes(bytes) {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // Fallback to fflate below
    }
  }
  return gunzipSync(bytes);
}

async function fetchVerifiedBytes(rawUrl, expectedSha256) {
  const versionedUrl = buildVersionedAssetUrl(rawUrl, undefined, expectedSha256);
  return fetchVerifiedAssetBytes({
    url: versionedUrl,
    expectedSha256,
    computeSha256: sha256Hex,
    fetchInit: { credentials: 'omit' },
    formatHttpError: status => `无法获取云端分析索引（HTTP ${status}）：${rawUrl}`,
    formatHashError: () => `云端分析索引校验失败：${rawUrl}`,
  });
}

async function fetchManifest(baseUrl) {
  const url = new URL('manifest.json', baseUrl).href;
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) {
    throw new Error(`无法读取云端分析清单（HTTP ${response.status}）。`);
  }
  const manifest = await response.json();
  if (manifest?.schema_version !== 1 || !manifest.profile?.signature || !manifest.files?.index) {
    throw new Error('云端分析清单格式无效。');
  }
  return manifest;
}

function loadManifest(baseUrl) {
  if (!manifestPromises.has(baseUrl)) {
    const pending = fetchManifest(baseUrl).catch(error => {
      manifestPromises.delete(baseUrl);
      throw error;
    });
    manifestPromises.set(baseUrl, pending);
  }
  return manifestPromises.get(baseUrl);
}

function getCachedParts(signature) {
  if (!partsBySignature.has(signature)) {
    partsBySignature.set(signature, {
      signature,
      index: null,
      bib: null,
      networkVolumes: {},
      pending: new Map(),
    });
  }
  return partsBySignature.get(signature);
}

async function preparePart(key, downloaded, cachedParts) {
  const raw = await gunzipBytes(await downloaded);
  if (key === 'index') {
    cachedParts.index = parseNeurostoreIndex(raw);
  } else if (key === 'bib') {
    const payload = JSON.parse(new TextDecoder().decode(raw));
    cachedParts.bib = parseNeurostoreBib(payload, cachedParts.index.studyCount);
  } else {
    cachedParts.networkVolumes[key] = parseYeoReferenceNifti(raw);
  }
}

function requestPart(baseUrl, manifest, key, pending) {
  if (pending.has(key)) return pending.get(key);
  const meta = manifest.files[key];
  const url = new URL(meta.file, baseUrl).href;
  const downloaded = fetchVerifiedBytes(url, meta.sha256).catch(error => {
    pending.delete(key);
    throw error;
  });
  const entry = { key, downloaded };
  pending.set(key, entry);
  return entry;
}

async function ensureParts(baseUrl, manifest, networkKeys, onProgress) {
  const cachedParts = getCachedParts(manifest.profile.signature);
  const keys = ['index', 'bib', ...networkKeys].filter(key =>
    !cachedParts[key] && !cachedParts.networkVolumes[key]
  );
  const total = keys.length;
  const assets = () => {
    const { index, bib, networkVolumes } = cachedParts;
    return { manifest, index, bib, networkVolumes };
  };
  if (!total) return assets();

  onProgress({
    phase: 'download',
    completed: 0,
    total,
    message: '正在按需下载 NeuroStore 文献索引与功能网络模板…',
  });
  let completed = 0;
  // Keep each request's own references so even a failed parse reaches every waiter.
  const entries = keys.map(key => requestPart(baseUrl, manifest, key, cachedParts.pending));
  await Promise.all(entries.map(async entry => {
    await entry.downloaded;
    completed++;
    onProgress({
      phase: 'download',
      completed,
      total,
      message: `正在按需下载云端分析索引（${completed}/${total}）…`,
    });
  }));

  // Prepare in order: the bibliography relies on the actual parsed study count.
  onProgress({
    phase: 'prepare',
    completed: 0,
    total,
    message: '正在解压并载入 NeuroStore 文献索引与功能网络模板…',
  });
  completed = 0;
  for (const entry of entries) {
    const { key } = entry;
    entry.prepared ??= preparePart(key, entry.downloaded, cachedParts).finally(() => {
      cachedParts.pending.delete(key);
    });
    await entry.prepared;
    completed++;
    const name = manifest.network_references?.[key]?.name || key;
    onProgress({
      phase: 'prepare',
      completed,
      total,
      message: completed === total ? '云端索引就绪，开始本地计算…' : `已载入 ${name}…`,
    });
  }
  return assets();
}

async function ensureSphereAssets(baseUrl, onProgress) {
  const manifest = await loadManifest(baseUrl);
  return ensureParts(baseUrl, manifest, ['yeo7', 'yeo17'], onProgress);
}

async function ensureAssets(baseUrl, onProgress) {
  const manifest = await loadManifest(baseUrl);
  const networkKeys = Object.keys(manifest.network_references || {}).filter(
    key => Boolean(manifest.files[key])
  );
  return ensureParts(baseUrl, manifest, networkKeys, onProgress);
}

const yieldToMacrotask = () => new Promise(resolve => setTimeout(resolve, 0));

self.onmessage = async event => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'cancel') {
    // A fast sphere may have already posted its result before the abort message arrives.
    if (activeJobs.has(msg.id)) cancelledJobs.add(msg.id);
    return;
  }

  if (msg.type === 'profile') {
    try {
      const manifest = await loadManifest(msg.baseUrl);
      self.postMessage({ type: 'profile', id: msg.id, profile: manifest.profile });
    } catch (error) {
      self.postMessage({ type: 'error', id: msg.id, message: error?.message || String(error) });
    }
    return;
  }

  if (['analyze', 'preloadSphere', 'decodeSphere'].includes(msg.type)) {
    const jobId = msg.id;
    activeJobs.add(jobId);
    const isCancelled = () => cancelledJobs.has(jobId);
    const emitProgress = progress => {
      if (!isCancelled()) self.postMessage({ type: 'progress', id: jobId, progress });
    };
    try {
      if (isCancelled()) throw new DOMException('分析已取消。', 'AbortError');
      const loadAssets = msg.type === 'analyze' ? ensureAssets : ensureSphereAssets;
      const assets = await loadAssets(msg.baseUrl, emitProgress);
      if (isCancelled()) throw new DOMException('分析已取消。', 'AbortError');
      let result;
      if (msg.type === 'preloadSphere') {
        result = { ready: true, profile: assets.manifest.profile };
      } else if (msg.type === 'decodeSphere') {
        result = analyzeCoordinateSphere({
          ...assets,
          xyz: msg.xyz,
          radiusMm: msg.radiusMm,
          schemes: msg.schemes,
        });
      } else {
        result = await runBrowserAnalysis({
          ...assets,
          volume: msg.volume,
          identity: msg.identity,
          onProgress: emitProgress,
          isCancelled,
          yieldStep: yieldToMacrotask,
        });
      }
      if (isCancelled()) throw new DOMException('分析已取消。', 'AbortError');
      self.postMessage({ type: 'result', id: jobId, result });
    } catch (error) {
      if (error?.name === 'AbortError' || isCancelled()) {
        self.postMessage({ type: 'cancelled', id: jobId });
      } else {
        self.postMessage({ type: 'error', id: jobId, message: error?.message || String(error) });
      }
    } finally {
      activeJobs.delete(jobId);
      cancelledJobs.delete(jobId);
    }
  }
};
