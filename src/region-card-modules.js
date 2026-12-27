import { loadAtlasMaps, loadMapCatalog } from './multimodal-data.js';

export const CARD_MODULES = ['cognition', 'network', 'tracts', 'multimodal', 'crossAtlas'];
export const DEFAULT_ENABLED_MODULES = new Set(['cognition', 'network']);
const storageKey = '3d-brain-card-modules-v2';
const supportedAtlases = new Set([
  'anatomical-mni152', 'aal3', 'brainnetome246', 'glasser360', 'schaefer100',
  'schaefer200', 'desikan-killiany', 'destrieux2009', 'brodmann',
]);

export function cardPreferences(saved) {
  const enabled = {};
  const open = {};
  for (const key of CARD_MODULES) {
    enabled[key] = typeof saved?.enabled?.[key] === 'boolean'
      ? saved.enabled[key]
      : DEFAULT_ENABLED_MODULES.has(key);
    // Missing keys must follow the current viewport and lens, even after other toggles.
    if (typeof saved?.open?.[key] === 'boolean') open[key] = saved.open[key];
  }
  return { enabled, open };
}

export function drawerOpen(key, preferences, { probe, compact }) {
  if (Object.hasOwn(preferences.open, key)) return preferences.open[key];
  if (probe) return false;
  return key === 'cognition' || (key === 'network' && !compact);
}

export function supportsRegionMaps({ atlasId, source, anatomyOnly, protocol }) {
  return !anatomyOnly && (source === 'atlas' || source === 'demo') && protocol !== 'file:' &&
    supportedAtlases.has(atlasId);
}

export function regionMetric(values, regionId) {
  const value = values?.[String(regionId)];
  if (!Number.isFinite(value)) return null;
  const valid = Object.values(values).filter(Number.isFinite);
  const mean = valid.reduce((sum, observation) => sum + observation, 0) / valid.length;
  const variance = valid.reduce((sum, observation) =>
    sum + (observation - mean) ** 2, 0) / valid.length;
  // Use the same empirical CDF as the whole-brain map. Tied observations share a rank.
  const count = valid.filter(observation => observation <= value).length;
  const percentile = 100 * count / valid.length;
  const z = variance > 0 ? (value - mean) / Math.sqrt(variance) : null;
  return { value, percentile, z };
}

export function regionMetrics(catalog, atlas, regionId) {
  const metrics = new Map();
  for (const entry of catalog.maps) {
    const stats = regionMetric(atlas.maps[entry.id], regionId);
    if (stats) metrics.set(entry.id, { ...entry, ...stats });
  }
  const available = [...metrics.values()];
  // PET units differ by tracer. Compare relative ranks, never raw binding values.
  const receptor = available
    .filter(entry => entry.id.startsWith('pet_') && /Receptor/i.test(entry.nameEn))
    .sort((left, right) => right.percentile - left.percentile)[0];
  const hierarchy = metrics.get('org_sa_axis') || metrics.get('micro_myelin') ||
    metrics.get('org_myelin');
  const physiology = metrics.get('metab_cmrglc') || metrics.get('met_cmrglu') ||
    metrics.get('meg_alpha');
  const clinical = atlas.atlasId === 'desikan-killiany' && available
    .filter(entry => entry.id.startsWith('enigma_'))
    .sort((left, right) => Math.abs(right.value) - Math.abs(left.value))[0];
  return [receptor, hierarchy, physiology, clinical].filter(Boolean);
}

const ENIGMA_DISORDERS = Object.freeze({
  scz: { zh: '精神分裂症', en: 'SCZ' },
  mdd: { zh: '重度抑郁', en: 'MDD' },
  bd: { zh: '双相障碍', en: 'BD' },
  adhd: { zh: '多动症', en: 'ADHD' },
  asd: { zh: '孤独症', en: 'ASD' },
  ocd: { zh: '强迫症', en: 'OCD' },
  epi: { zh: '癫痫', en: 'Epilepsy' },
  tlel: { zh: '左侧颞叶癫痫', en: 'TLE-L' },
  '22q': { zh: '22q11.2 缺失', en: '22q11.2' },
});

function metricLabel(entry, english) {
  if (entry.id.startsWith('pet_')) return entry.nameEn.split(' ')[0];
  if (entry.id === 'org_sa_axis') return english ? 'S–A Axis' : 'S–A 轴';
  if (entry.id.includes('myelin')) {
    return english ? 'Myelin proxy (T1w/T2w)' : '髓鞘相关 (T1w/T2w)';
  }
  if (entry.id.startsWith('enigma_')) {
    const parts = entry.id.split('_');
    const disorder = ENIGMA_DISORDERS[parts[1]];
    const measure = parts[2] === 'sv'
      ? (english ? 'SV' : '皮层下体积')
      : (english ? 'CT' : '皮层厚度');
    const name = disorder
      ? (english ? disorder.en : disorder.zh)
      : (parts[1] || '').toUpperCase();
    return english ? `ENIGMA ${name} (${measure})` : `ENIGMA ${name}·${measure}`;
  }
  return entry.id === 'meg_alpha' ? 'MEG α' : 'CMRGlu';
}

function formatPercentile(value, english) {
  const rounded = Math.round(value);
  return english ? `${rounded}th pct` : `第 ${rounded} 百分位`;
}

function element(document, tag, content, className) {
  const node = document.createElement(tag);
  if (content) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function mountRegionMaps(document, anchor, onOpenBrainMap) {
  const drawer = element(document, 'details', '', 'profile-drawer multimodal-region-profile');
  drawer.id = 'multimodalRegionProfile';
  drawer.dataset.module = 'multimodal';
  const summary = element(document, 'summary');
  const title = element(document, 'span');
  const meta = element(document, 'span', '', 'profile-drawer-meta');
  summary.append(title, meta);
  const body = element(document, 'div', '', 'profile-drawer-body');
  body.setAttribute('aria-live', 'polite');
  drawer.append(summary, body);
  anchor.after(drawer);

  function renderMetrics(metrics, english) {
    const noData = english ? 'No valid regional values' : '此脑区暂无有效数据';
    if (!metrics.length) {
      meta.textContent = noData;
      body.textContent = noData;
      return;
    }
    const rank = entry => formatPercentile(entry.percentile, english);
    meta.textContent = metrics.slice(0, 2)
      .map(entry => `${metricLabel(entry, english)} ${rank(entry)}`).join(' · ');
    const grid = element(document, 'div', '', 'region-metric-grid');
    for (const entry of metrics) {
      const isClickable = Boolean(onOpenBrainMap);
      const tile = element(
        document,
        isClickable ? 'button' : 'div',
        '',
        isClickable ? 'region-metric-tile' : '',
      );
      if (isClickable) {
        tile.type = 'button';
        tile.onclick = () => onOpenBrainMap(entry.id);
      }
      const mapTitle = english ? entry.nameEn : entry.nameZh;
      tile.title = isClickable
        ? (english ? `${mapTitle} — Open in Brain Maps` : `${mapTitle} — 在「从脑图开始」查看全脑分布`)
        : mapTitle;
      const isClinical = entry.id.startsWith('enigma_');
      const zText = entry.z === null ? '—' : entry.z.toFixed(2);
      const signedD = `${entry.value >= 0 ? '+' : ''}${Number(entry.value).toFixed(3)}`;
      const statLine = isClinical
        ? `${rank(entry)} · d ${signedD}`
        : `${rank(entry)} · ${english ? 'z' : '标准分 z'} ${zText}`;
      const valueLine = isClinical
        ? `Cohen's d (${entry.unit || 'd'})`
        : `${entry.value} ${entry.unit || ''}`.trim();
      const head = element(document, 'strong', metricLabel(entry, english));
      if (isClickable) {
        head.append(element(document, 'span', ' ↗', 'region-metric-arrow'));
      }
      tile.append(
        head,
        element(document, 'span', statLine),
        element(document, 'small', valueLine),
      );
      grid.append(tile);
    }
    body.replaceChildren(grid);
    let note = english
      ? 'Percentiles and z-scores are computed across valid regions in this atlas.'
      : '百分位与标准分 z 均仅计本图谱有效脑区；点击任一指标卡片可直达对应全脑脑图。';
    if (metrics.some(entry => entry.id.startsWith('pet_'))) {
      note += english ? ' PET shows the highest receptor percentile.' : 'PET 显示百分位最高的受体。';
    }
    if (metrics.some(entry => entry.id.startsWith('enigma_'))) {
      note += english ? ' ENIGMA shows the largest |d|.' : 'ENIGMA 显示效应量绝对值最大的一项。';
    }
    body.append(element(document, 'p', note, 'control-note'));
  }

  const cache = new Map();
  let revision = 0;
  let requestedHere = false;
  function allowLoading() {
    requestedHere = true;
  }

  async function refresh({ atlasId, regionId, english, visible }) {
    const request = ++revision;
    title.textContent = english ? 'Multimodal Profile' : '多模态脑区剖面';
    meta.textContent = english ? 'Receptors · Gradients' : '受体 · 梯度 · 代谢';
    body.replaceChildren();
    if (drawer.hidden) return;
    const canLoad = () => request === revision && visible && drawer.open && !drawer.hidden;
    if (!cache.has(atlasId)) {
      if (!canLoad()) return;
      // A saved open drawer on an incoming deep link must not cause a first-load fetch.
      if (!requestedHere) {
        const load = element(document, 'button', english ? 'Load profile' : '加载剖面', 'quiet');
        load.type = 'button';
        load.onclick = () => {
          allowLoading();
          refresh({ atlasId, regionId, english, visible });
        };
        body.append(load);
        return;
      }
      body.textContent = english ? 'Loading…' : '正在加载…';
      try {
        const catalog = await loadMapCatalog();
        // Closing or switching atlases during the catalog request must not start a second fetch.
        if (!canLoad()) return;
        const atlas = await loadAtlasMaps(catalog, atlasId);
        cache.set(atlasId, { catalog, atlas });
      } catch {
        if (canLoad()) body.textContent = english
          ? 'Load failed. Reopen to retry.'
          : '加载失败，请重新展开重试。';
        return;
      }
    }
    if (request !== revision) return;
    const { catalog, atlas } = cache.get(atlasId);
    renderMetrics(regionMetrics(catalog, atlas, regionId), english);
  }
  return { drawer, refresh, allowLoading };
}

function mountManager(document, panel, onChange, onReset) {
  const manager = element(document, 'details');
  manager.id = 'cardModuleManager';
  const summary = element(document, 'summary');
  const title = element(document, 'span');
  const meta = element(document, 'span', '', 'profile-drawer-meta');
  summary.append(title, meta);
  manager.append(summary);
  const options = new Map();
  for (const key of CARD_MODULES) {
    const label = element(document, 'label');
    const text = element(document, 'span');
    const input = element(document, 'input');
    input.type = 'checkbox';
    input.value = key;
    input.onchange = () => onChange(key, input.checked);
    label.append(input, text);
    manager.append(label);
    options.set(key, { label, text, input });
  }
  const reset = element(document, 'button', '', 'quiet');
  reset.type = 'button';
  reset.onclick = onReset;
  manager.append(reset);
  panel.append(manager);

  return (drawers, enabled, english, hidden) => {
    let total = 0;
    let count = 0;
    for (const [key, { label, text, input }] of options) {
      const drawer = drawers.get(key);
      label.hidden = !drawer || drawer.hidden;
      if (label.hidden) continue;
      text.textContent = drawer.querySelector('summary > span').textContent;
      input.checked = enabled[key];
      total += 1;
      if (input.checked) count += 1;
    }
    manager.hidden = hidden || total <= 1;
    title.textContent = english ? 'Manage modules' : '管理板块';
    meta.textContent = english ? `${count}/${total} enabled` : `已启 ${count}/${total}`;
    reset.textContent = english ? 'Restore defaults' : '恢复默认';
  };
}

export function createRegionCardModules({ document, window, getContext, onOpenBrainMap }) {
  const byId = id => document.getElementById(id);
  const card = byId('floatingCard');
  const panel = byId('profilePanel');
  const summary = byId('regionSummary');
  const tracts = byId('linkedTractsProfile');
  const crossAtlas = byId('crossAtlasProfile');
  const maps = mountRegionMaps(document, tracts || crossAtlas, onOpenBrainMap);
  const mobile = window.matchMedia('(max-width: 760px)');
  let preferences = cardPreferences();
  try {
    preferences = cardPreferences(JSON.parse(window.localStorage.getItem(storageKey)));
  } catch {
    // Restricted embeds can deny access to localStorage itself.
  }

  function save() {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(preferences));
    } catch {
      // Keep the in-memory choices for this session.
    }
    refresh();
  }
  const updateManager = mountManager(document, panel, (key, enabled) => {
    preferences.enabled[key] = enabled;
    if (enabled && !DEFAULT_ENABLED_MODULES.has(key)) {
      preferences.open[key] = true;
      if (key === 'multimodal') maps.allowLoading();
    }
    save();
  }, () => {
    preferences = cardPreferences();
    save();
  });

  // Native toggle events are asynchronous and coalesced. Ignore the events caused by
  // restoring defaults when region-analysis replaces the first two drawers.
  const restored = new WeakMap();
  panel.addEventListener('toggle', event => {
    const drawer = event.target;
    const key = drawer.dataset.module;
    if (!CARD_MODULES.includes(key) || restored.get(drawer) === drawer.open) return;
    if (key === 'multimodal' && drawer.open) maps.allowLoading();
    preferences.open[key] = drawer.open;
    save();
  }, true);

  function refresh() {
    const context = getContext();
    const { atlasId, anatomyOnly, english, probe } = context;
    const regionId = summary.dataset.regionId;
    const preview = card.dataset.preview === 'true';
    const compact = mobile.matches && card.dataset.expanded === 'false';
    crossAtlas.querySelector('summary > span').textContent =
      english ? 'Cross-Atlas Match' : '同点图谱对照';
    maps.drawer.hidden = !regionId || preview || !supportsRegionMaps({
      ...context, protocol: window.location.protocol,
    });
    const drawers = new Map();
    for (const drawer of panel.querySelectorAll('details.profile-drawer')) {
      const key = drawer.dataset.module;
      drawers.set(key, drawer);
      drawer.dataset.moduleHidden = String(!preferences.enabled[key]);
      const open = drawerOpen(key, preferences, { probe, compact });
      restored.set(drawer, open);
      if (drawer.open !== open) drawer.open = open;
    }
    updateManager(drawers, preferences.enabled, english, preview || anatomyOnly);
    maps.refresh({
      atlasId, regionId, english,
      visible: !card.hidden && preferences.enabled.multimodal,
    });
  }

  // Observe only the elements owned by other renderers. Never observe our own metric
  // tiles or checkboxes, which would cause a render loop.
  const observer = new window.MutationObserver(refresh);
  observer.observe(summary, { childList: true });
  observer.observe(card, { attributeFilter: ['data-expanded', 'data-preview', 'hidden'] });
  observer.observe(crossAtlas, { attributeFilter: ['hidden'] });
  if (tracts) observer.observe(tracts, { attributeFilter: ['hidden'] });
  mobile.addEventListener('change', refresh);
  refresh();
}
