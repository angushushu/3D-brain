import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CARD_MODULES,
  DEFAULT_ENABLED_MODULES,
  cardPreferences,
  createRegionCardModules,
  drawerOpen,
  regionMetric,
  regionMetrics,
  supportsRegionMaps,
} from '../src/region-card-modules.js';

function readAsset(file) {
  const path = new URL(`../public/multimodal/${file}.json`, import.meta.url);
  return JSON.parse(readFileSync(path, 'utf8'));
}

const catalog = readAsset('reference-maps-catalog');

test('cognition and network are enabled by default, with optional modules opt-in', () => {
  const preferences = cardPreferences();
  assert.deepEqual(CARD_MODULES, ['cognition', 'network', 'tracts', 'multimodal', 'crossAtlas']);
  assert.deepEqual(
    CARD_MODULES.filter(key => preferences.enabled[key]),
    ['cognition', 'network'],
  );
  assert.ok(CARD_MODULES.every(key => preferences.enabled[key] === DEFAULT_ENABLED_MODULES.has(key)));
  const open = context => CARD_MODULES.filter(key => drawerOpen(key, preferences, context));
  assert.deepEqual(open({}), ['cognition', 'network']);
  assert.deepEqual(open({ compact: true }), ['cognition']);
  assert.deepEqual(open({ probe: true }), []);
  assert.deepEqual(open({ probe: true, compact: true }), []);
});

test('only explicit boolean preferences override responsive defaults', () => {
  const saved = {
    enabled: { network: false, tracts: true, multimodal: 'true', unknown: true, cognition: 'false' },
    open: { cognition: false, tracts: true, network: 'false', unknown: true },
  };
  const preferences = cardPreferences(saved);
  assert.deepEqual(preferences.open, { cognition: false, tracts: true });
  assert.equal(preferences.enabled.network, false);
  assert.equal(preferences.enabled.cognition, true);
  assert.equal(preferences.enabled.tracts, true);
  assert.equal(preferences.enabled.multimodal, false);
  assert.equal(drawerOpen('cognition', preferences, {}), false);
  assert.equal(drawerOpen('tracts', preferences, { probe: true }), true);
  assert.equal(drawerOpen('network', preferences, {}), true);
  assert.equal(drawerOpen('network', preferences, { compact: true }), false);
  assert.deepEqual(cardPreferences(null), cardPreferences());
});

test('multimodal capability matches the packaged catalog and rejects lookalike uploads', () => {
  for (const atlasId of Object.keys(catalog.atlases)) {
    const context = { source: 'atlas', atlasId, protocol: 'https:' };
    assert.equal(supportsRegionMaps(context), true);
    assert.equal(supportsRegionMaps({ ...context, source: 'user' }), false);
    assert.equal(supportsRegionMaps({ ...context, anatomyOnly: true }), false);
    assert.equal(supportsRegionMaps({ ...context, protocol: 'file:' }), false);
  }
  for (const atlasId of ['hcp1065-tracts', 'mouse-ccfv3', '']) {
    assert.equal(supportsRegionMaps({ source: 'atlas', atlasId }), false);
  }
});

test('regional ranks use valid observations, inclusive ties and population z scores', () => {
  const values = { 10: 2, 20: 2, 30: 4, 40: 0, 50: null, 60: NaN, 70: Infinity };
  assert.deepEqual(regionMetric(values, 10), { value: 2, percentile: 75, z: 0 });
  assert.equal(regionMetric(values, '30').percentile, 100);
  assert.ok(Math.abs(regionMetric(values, 30).z - Math.SQRT2) < 1e-12);
  assert.equal(regionMetric(values, 40).percentile, 25);
  assert.equal(regionMetric({ 10: 0 }, 10).z, null);
  for (const id of [50, 60, 70, 80]) assert.equal(regionMetric(values, id), null);
});

test('DK metrics use catalog IDs and preserve the sign of the largest effect', () => {
  const atlas = readAsset('maps/desikan-killiany');
  const metrics = regionMetrics(catalog, atlas, 1);
  assert.match(metrics[0].nameEn, /receptor/i);
  assert.deepEqual(metrics.slice(1).map(entry => entry.id),
    ['org_sa_axis', 'metab_cmrglc', 'enigma_scz_ct']);
  assert.equal(metrics[3].value, atlas.details.enigma_scz_ct['1'].d);
  assert.deepEqual(regionMetrics(catalog, atlas, 999999), []);
});

test('PET rank beats raw magnitude, transporters are excluded and fallback maps work', () => {
  const atlas = {
    atlasId: 'aal3',
    maps: {
      pet_5ht1a: { 1: 50, 2: 100 },
      pet_d2: { 1: 1, 2: 0 },
      pet_dat: { 1: 500, 2: 0 },
      micro_myelin: { 1: 2 },
      meg_alpha: { 1: 4 },
      enigma_scz_ct: { 1: -0.5 },
    },
  };
  const metrics = regionMetrics(catalog, atlas, 1);
  assert.deepEqual(metrics.map(entry => entry.id), ['pet_d2', 'micro_myelin', 'meg_alpha']);
});

// Keep the controller test independent of a browser installation. Only the elements owned
// by the host application need IDs before the controller mounts its own two details nodes.
function mountTestCard(saved) {
  function createElement(tagName) {
    return {
      tagName,
      dataset: {},
      children: [],
      append(...nodes) {
        this.children.push(...nodes);
      },
      after(node) {
        elements[node.id] = node;
      },
      replaceChildren(...nodes) {
        this.children = nodes;
      },
      querySelector() {
        return this.children[0]?.children[0] || createElement('span');
      },
      setAttribute() {},
      addEventListener(type, handler) {
        this[type] = handler;
      },
    };
  }
  const elements = {
    profilePanel: createElement('div'),
    floatingCard: createElement('aside'),
    regionSummary: createElement('div'),
    crossAtlasProfile: createElement('details'),
    linkedTractsProfile: createElement('details'),
  };
  const panel = elements.profilePanel;
  elements.regionSummary.dataset.regionId = '1';
  panel.querySelectorAll = () => [elements.multimodalRegionProfile];
  const storage = new Map([['3d-brain-card-modules-v2', JSON.stringify(saved)]]);
  createRegionCardModules({
    document: { createElement, getElementById: id => elements[id] },
    window: {
      localStorage: {
        getItem: key => storage.get(key),
        setItem: (key, value) => storage.set(key, value),
      },
      location: { protocol: 'https:' },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      MutationObserver: class {
        observe() {}
      },
    },
    getContext: () => ({ atlasId: 'aal3', source: 'atlas' }),
  });
  const drawer = elements.multimodalRegionProfile;
  function toggle(open) {
    drawer.open = open;
    panel.toggle({ target: drawer });
  }
  return { drawer, toggle, storage };
}

test('restore waits for intent and closing during catalog load defers the atlas', async t => {
  const requests = [];
  let deliverCatalog;
  const pendingCatalog = new Promise(resolve => {
    deliverCatalog = resolve;
  });
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (url.endsWith('catalog.json')) await pendingCatalog;
    return Response.json(url.endsWith('catalog.json') ? catalog : readAsset('maps/aal3'));
  });
  const { drawer, toggle, storage } = mountTestCard({
    enabled: { multimodal: true },
    open: { multimodal: true },
  });
  toggle(true); // Native toggle dispatched by restoring the saved state.
  assert.deepEqual(requests, []);
  const body = drawer.children[1];
  body.children[0].onclick();
  toggle(false);
  deliverCatalog();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['./multimodal/reference-maps-catalog.json']);
  assert.equal(JSON.parse(storage.get('3d-brain-card-modules-v2')).open.multimodal, false);
  toggle(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[1], './multimodal/maps/aal3.json');
  assert.equal(body.children[0].className, 'region-metric-grid');
  toggle(false);
  toggle(true);
  assert.equal(requests.length, 2);
});
