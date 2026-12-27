import test from 'node:test';
import assert from 'node:assert/strict';
import { createAtlasPickerController } from '../src/atlas-picker.js';

function createMockElement(tagName = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    type: '',
    hidden: false,
    title: '',
    textContent: '',
    innerHTML: '',
    value: '',
    dataset: {},
    style: {},
    options: [],
    get children() { return children; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) {
      children.length = 0;
      for (const node of nodes) {
        if (node && node.isFragment) children.push(...node.children);
        else if (node) children.push(node);
      }
    },
    contains(target) {
      if (target === el) return true;
      return children.some(child => child === target || child?.contains?.(target));
    },
    getBoundingClientRect() {
      return { left: 40, top: 14, right: 200, bottom: 43, width: 160, height: 29 };
    },
    focus() {},
    scrollIntoView() {},
  };
  return el;
}

function collectOptions(node, out = []) {
  for (const child of node.children || []) {
    if (child.getAttribute?.('role') === 'option') out.push(child);
    collectOptions(child, out);
  }
  return out;
}

test('Porcelain atlas picker opens pure-DOM listbox, groups gray/white matter, supports keyboard & syncs hidden select', () => {
  const select = createMockElement('select');
  select.id = 'atlasChoice';
  select.options = [
    { value: '', textContent: '选择内置图谱' },
    { value: 'anatomical-mni152', textContent: 'Harvard–Oxford 解剖组合' },
    { value: 'aal3', textContent: 'AAL3 解剖图谱 (166区)' },
    { value: 'hcp1065-tracts', textContent: 'HCP-1065 白质纤维束 · 流线 (46束)' },
  ];
  select.value = 'anatomical-mni152';

  const trigger = createMockElement('button');
  trigger.id = 'atlasPickerBtn';

  const panel = createMockElement('div');
  panel.id = 'atlasPickerPanel';
  panel.hidden = true;

  const docListeners = new Map();
  const fakeDoc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    getElementById(id) {
      if (id === 'atlasChoice') return select;
      if (id === 'atlasPickerBtn') return trigger;
      if (id === 'atlasPickerPanel') return panel;
      return null;
    },
    createElement: tag => createMockElement(tag),
    createDocumentFragment: () => ({ isFragment: true, children: [], append(...n) { this.children.push(...n); } }),
    addEventListener(type, fn) { docListeners.set(type, fn); },
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
  };

  const entries = [
    { id: 'anatomical-mni152', title: 'Harvard–Oxford 解剖组合', tissue: 'gray-matter', regionCount: 139 },
    { id: 'aal3', title: 'AAL3 解剖图谱', tissue: 'gray-matter', regionCount: 166 },
    { id: 'hcp1065-tracts', title: 'HCP-1065 白质纤维束 · 流线 (46束)', tissue: 'white-matter', regionCount: 46 },
  ];

  let ticks = 0;
  let changeEvents = 0;
  select.addEventListener('change', () => { changeEvents += 1; });

  const picker = createAtlasPickerController({
    document: fakeDoc,
    window: fakeWin,
    getEntries: () => entries,
    getLanguage: () => 'zh',
    getTranslations: () => ({ selectAtlas: '选择内置图谱', atlasGroupGray: '灰质图谱', atlasGroupWhite: '白质图谱' }),
    onTick: () => { ticks += 1; },
  });

  assert.equal(trigger.dataset.tissue, 'gray-matter');
  assert.equal(picker.isOpen(), false);

  // Open via click
  trigger.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  assert.equal(picker.isOpen(), true);
  assert.equal(panel.hidden, false);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');

  const opts = collectOptions(panel);
  assert.equal(opts.length, 3);
  assert.equal(opts[0].getAttribute('aria-selected'), 'true');
  assert.equal(opts[2].dataset.tissue, 'white-matter');

  // Click HCP-1065 white-matter tractography
  opts[2].dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  assert.equal(picker.isOpen(), false);
  assert.equal(select.value, 'hcp1065-tracts');
  assert.equal(trigger.dataset.tissue, 'white-matter');
  assert.equal(ticks, 1);
  assert.equal(changeEvents, 1);

  // Reopen and navigate with ArrowUp + Enter to AAL3
  trigger.dispatchEvent({ type: 'keydown', key: 'ArrowUp', preventDefault() {} });
  assert.equal(picker.isOpen(), true);
  panel.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
  assert.equal(select.value, 'aal3');
  assert.equal(trigger.dataset.tissue, 'gray-matter');
  assert.equal(picker.isOpen(), false);

  // Escape stops propagation so a single Esc only closes the picker.
  picker.open();
  assert.equal(picker.isOpen(), true);
  let escPrevented = false;
  let escStopped = false;
  panel.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });
  assert.equal(picker.isOpen(), false);
  assert.equal(escPrevented, true);
  assert.equal(escStopped, true);
});

test('surface mode hides stale voxel atlas checkmarks and displays surface mode notice', () => {
  const select = createMockElement('select');
  select.id = 'atlasChoice';
  select.options = [
    { value: 'aal3', textContent: 'AAL3 解剖图谱 (166区)' },
  ];
  select.value = 'aal3';
  const trigger = createMockElement('button');
  trigger.id = 'atlasPickerBtn';
  const panel = createMockElement('div');
  panel.id = 'atlasPickerPanel';
  panel.hidden = true;

  const fakeDoc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    getElementById(id) {
      if (id === 'atlasChoice') return select;
      if (id === 'atlasPickerBtn') return trigger;
      if (id === 'atlasPickerPanel') return panel;
      return null;
    },
    createElement: tag => createMockElement(tag),
    createDocumentFragment: () => ({ isFragment: true, children: [], append(...n) { this.children.push(...n); } }),
    addEventListener() {},
  };
  const picker = createAtlasPickerController({
    document: fakeDoc,
    window: { innerWidth: 1280, innerHeight: 800, addEventListener() {} },
    getEntries: () => [{ id: 'aal3', title: 'AAL3 解剖图谱', tissue: 'gray-matter', regionCount: 166 }],
    getSurfaceModeState: () => ({ visible: true, mode: 'surface', onSelectMode() {} }),
    getLanguage: () => 'zh',
  });
  picker.open();
  const opts = collectOptions(panel);
  assert.equal(opts.length, 1);
  assert.equal(opts[0].getAttribute('aria-selected'), 'false');
  assert.ok(panel.children.some(child => child.className === 'atlas-picker-surface-notice'));
});

test('two-column dock atlas picker supports left/right/down grid navigation and footer import action', () => {
  const select = createMockElement('select');
  select.id = 'atlasChoice';
  select.options = [
    { value: 'a1', textContent: 'Atlas 1' },
    { value: 'a2', textContent: 'Atlas 2' },
    { value: 'a3', textContent: 'Atlas 3' },
    { value: 'a4', textContent: 'Atlas 4' },
    { value: 'wm1', textContent: 'WM 1' },
  ];
  select.value = 'a1';
  const trigger = createMockElement('button');
  trigger.id = 'atlasPickerBtn';
  const panel = createMockElement('div');
  panel.id = 'atlasPickerPanel';
  panel.hidden = true;

  const fakeDoc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    getElementById(id) {
      if (id === 'atlasChoice') return select;
      if (id === 'atlasPickerBtn') return trigger;
      if (id === 'atlasPickerPanel') return panel;
      return null;
    },
    createElement: tag => createMockElement(tag),
    createDocumentFragment: () => ({ isFragment: true, children: [], append(...n) { this.children.push(...n); } }),
    addEventListener() {},
  };
  let imported = 0;
  const picker = createAtlasPickerController({
    document: fakeDoc,
    window: { innerWidth: 1280, innerHeight: 800, addEventListener() {} },
    preferAbove: true,
    getEntries: () => [
      { id: 'a1', title: 'Atlas 1', tissue: 'gray-matter' },
      { id: 'a2', title: 'Atlas 2', tissue: 'gray-matter' },
      { id: 'a3', title: 'Atlas 3', tissue: 'gray-matter' },
      { id: 'a4', title: 'Atlas 4', tissue: 'gray-matter' },
      { id: 'wm1', title: 'WM 1', tissue: 'white-matter' },
    ],
    onImportAtlas: () => { imported += 1; },
    getLanguage: () => 'zh',
  });
  picker.open();
  const listbox = panel.children.find(child => child.getAttribute('role') === 'listbox');
  const opts = collectOptions(panel);
  assert.equal(opts[0].dataset.highlighted, 'true');

  // ArrowRight moves to column 2 (a2), ArrowDown moves down one row in 2-col grid (a4).
  panel.dispatchEvent({ type: 'keydown', key: 'ArrowRight', target: listbox, preventDefault() {} });
  assert.equal(opts[1].dataset.highlighted, 'true');
  panel.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: listbox, preventDefault() {} });
  assert.equal(opts[3].dataset.highlighted, 'true');
  panel.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', target: listbox, preventDefault() {} });
  assert.equal(opts[2].dataset.highlighted, 'true');

  // Footer import button fires callback and closes picker.
  const footer = panel.children.find(child => child.className === 'atlas-picker-footer');
  const importBtn = footer.children[0].children[0];
  importBtn.dispatchEvent({ type: 'click' });
  assert.equal(imported, 1);
  assert.equal(picker.isOpen(), false);
});
