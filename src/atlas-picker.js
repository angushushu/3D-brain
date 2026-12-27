const CHECK_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.5 11.7 12.8 4.8"/></svg>';
const CHEVRON_SVG = '<svg class="atlas-picker-chevron" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>';
const COUNT_SUFFIX_RE = /\s*[（(]\s*\d+\s*(?:区|束|tracts?|regions?|parcels?)?\s*[）)]\s*$/i;

function stripCountSuffix(title, hasCount) {
  const clean = String(title || '').trim();
  if (!hasCount) return clean;
  return clean.replace(COUNT_SUFFIX_RE, '').trim() || clean;
}

function formatCountLabel(entry, language) {
  const count = Number(entry?.regionCount);
  if (!Number.isFinite(count) || count <= 0) return '';
  if (entry?.tissue === 'white-matter') {
    return language === 'en' ? `${count} tracts` : `${count} 束`;
  }
  return language === 'en' ? `${count}` : `${count} 区`;
}

function optionTextMap(select) {
  const map = new Map();
  if (!select) return map;
  for (const opt of select.options) {
    if (opt.value) map.set(opt.value, opt.textContent.trim());
  }
  return map;
}

/**
 * Porcelain Ceramic+ pure-DOM floating atlas picker.
 * Bidirectionally synced with hidden <select id="atlasChoice"> without relying on
 * native OS select popups or the HTML Popover API (compatible with Zotero 7 Gecko 115+).
 */
export function createAtlasPickerController({
  document,
  window: win = document?.defaultView || globalThis.window,
  getEntries = () => [],
  getEditionLink = () => null,
  getLanguage = () => 'zh',
  getTranslations = () => ({}),
  onTick = () => {},
  onOpenChange = () => {},
  getAnchorElement = () => document.getElementById('atlasPickerBtn'),
  getSurfaceModeState = () => null,
  onOpenDirectory = null,
  onImportAtlas = null,
  onSyncTrigger = null,
  preferAbove = false,
}) {
  const select = document.getElementById('atlasChoice');
  const trigger = document.getElementById('atlasPickerBtn');
  const panel = document.getElementById('atlasPickerPanel');

  if (!select || !trigger || !panel) {
    return {
      isOpen: () => false,
      open: () => {},
      close: () => {},
      toggle: () => {},
      sync: () => {},
    };
  }

  let openState = false;
  let highlightedIndex = -1;
  let optionNodes = [];
  let listbox = panel;
  const anchor = () => getAnchorElement() || trigger;
  if (preferAbove) {
    panel.dataset.layout = 'dock';
    panel.setAttribute('role', 'dialog');
  }

  function findEntryById(id) {
    return getEntries().find(entry => entry.id === id) || null;
  }

  function resolveTitle(entry, labelsById) {
    return labelsById.get(entry.id) || entry.title || entry.id;
  }

  function renderTrigger() {
    const labelsById = optionTextMap(select);
    const activeId = select.value || '';
    const activeEntry = findEntryById(activeId);
    const strings = getTranslations();
    const rawTitle = activeEntry
      ? resolveTitle(activeEntry, labelsById)
      : (labelsById.get(activeId) || strings.selectAtlas || '选择内置图谱');
    const isWhite = activeEntry?.tissue === 'white-matter';

    trigger.dataset.tissue = isWhite ? 'white-matter' : 'gray-matter';
    trigger.title = rawTitle;
    trigger.setAttribute('aria-label', `${strings.selectAtlas || '图谱'}: ${rawTitle}`);

    const dot = document.createElement('span');
    dot.className = 'atlas-picker-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'atlas-picker-label';
    label.textContent = stripCountSuffix(rawTitle, Boolean(activeEntry?.regionCount));

    const chevronWrap = document.createElement('span');
    chevronWrap.className = 'atlas-picker-chevron-wrap';
    chevronWrap.setAttribute('aria-hidden', 'true');
    chevronWrap.innerHTML = CHEVRON_SVG;

    trigger.replaceChildren(dot, label, chevronWrap);
    onSyncTrigger?.(activeEntry, label.textContent);
  }

  function createHeader(language, surface) {
    const header = document.createElement('header');
    header.className = 'atlas-picker-header';
    const title = document.createElement('strong');
    title.textContent = language === 'en' ? 'Parcellation Atlas' : '选择脑区分区图谱';
    header.append(title);
    if (!surface?.visible) return header;
    const modeSwitch = document.createElement('div');
    modeSwitch.className = 'brain-map-seg';
    for (const [mode, zh, en] of [['volume', '体素', 'Volume'], ['surface', '表面', 'Surface']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.mode = mode;
      button.textContent = language === 'en' ? en : zh;
      const pressed = mode === surface.mode;
      button.className = pressed ? 'brain-map-seg-btn active' : 'brain-map-seg-btn';
      button.setAttribute('aria-pressed', String(pressed));
      button.addEventListener('click', () => {
        if (pressed) return;
        close({ restoreFocus: true });
        surface.onSelectMode(mode);
      });
      modeSwitch.append(button);
    }
    header.append(modeSwitch);
    return header;
  }

  function createOptionRow(entry, labelsById, language, { isSurfaceMode = false } = {}) {
    const rawTitle = resolveTitle(entry, labelsById);
    const countLabel = formatCountLabel(entry, language);
    const isSelected = !isSurfaceMode && select.value === entry.id;
    const isWhite = entry.tissue === 'white-matter';

    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'atlas-picker-option';
    row.id = `atlas-opt-${entry.id}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(isSelected));
    row.dataset.value = entry.id;
    row.dataset.tissue = isWhite ? 'white-matter' : 'gray-matter';
    row.dataset.searchText = rawTitle.toLowerCase();

    const check = document.createElement('span');
    check.className = 'atlas-picker-check';
    check.setAttribute('aria-hidden', 'true');
    if (isSelected) check.innerHTML = CHECK_SVG;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'atlas-picker-title';
    titleSpan.textContent = stripCountSuffix(rawTitle, Boolean(countLabel));

    const countSpan = document.createElement('span');
    countSpan.className = isWhite ? 'atlas-picker-count is-wm' : 'atlas-picker-count';
    countSpan.textContent = countLabel;

    row.append(check, titleSpan, countSpan);

    row.addEventListener('pointerenter', () => {
      const idx = optionNodes.indexOf(row);
      if (idx >= 0) setHighlight(idx, { scroll: false });
    });

    row.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      commitSelection(entry.id);
    });

    return row;
  }

  function renderPanelOptions() {
    const entries = getEntries();
    const labelsById = optionTextMap(select);
    const language = getLanguage();
    const strings = getTranslations();
    const grayEntries = entries.filter(entry => entry.tissue !== 'white-matter');
    const whiteEntries = entries.filter(entry => entry.tissue === 'white-matter');
    const showGroups = grayEntries.length > 0 && whiteEntries.length > 0;

    const frag = document.createDocumentFragment();
    optionNodes = [];
    const surface = getSurfaceModeState();
    const isSurfaceMode = surface?.mode === 'surface';
    if (preferAbove || surface?.visible) frag.append(createHeader(language, surface));
    if (isSurfaceMode) {
      const notice = document.createElement('p');
      notice.className = 'atlas-picker-surface-notice';
      notice.textContent = language === 'en'
        ? 'Surface template active · Selecting a voxel atlas below switches back to Volume mode.'
        : '当前为皮层表面模板 · 选择下方体素图谱将切回体素模式。';
      frag.append(notice);
    }
    const groups = document.createDocumentFragment();

    const appendGroup = (groupEntries, groupTitle) => {
      if (!groupEntries.length) return;
      const groupWrap = document.createElement('div');
      groupWrap.className = 'atlas-picker-group';
      groupWrap.setAttribute('role', 'group');
      if (showGroups && groupTitle) {
        const heading = document.createElement('div');
        heading.className = 'atlas-picker-group-label';
        const nameEl = document.createElement('span');
        nameEl.textContent = groupTitle;
        const countEl = document.createElement('span');
        countEl.className = 'atlas-picker-group-count';
        countEl.textContent = String(groupEntries.length);
        heading.append(nameEl, countEl);
        groupWrap.setAttribute('aria-label', groupTitle);
        groupWrap.append(heading);
      }
      let container = groupWrap;
      if (preferAbove && groupEntries === grayEntries) {
        container = document.createElement('div');
        container.className = 'atlas-picker-grid';
        groupWrap.append(container);
      }
      for (const entry of groupEntries) {
        const row = createOptionRow(entry, labelsById, language, { isSurfaceMode });
        optionNodes.push(row);
        if (preferAbove) row.tabIndex = -1;
        container.append(row);
      }
      groups.append(groupWrap);
    };

    appendGroup(grayEntries, strings.atlasGroupGray || (language === 'en' ? 'Gray-Matter Atlases' : '灰质图谱'));
    if (showGroups) {
      const divider = document.createElement('div');
      divider.className = 'atlas-picker-divider';
      divider.setAttribute('role', 'separator');
      groups.append(divider);
    }
    appendGroup(whiteEntries, strings.atlasGroupWhite || (language === 'en' ? 'White-Matter Atlases' : '白质图谱'));

    if (preferAbove) {
      listbox = document.createElement('div');
      listbox.setAttribute('role', 'listbox');
      listbox.setAttribute('aria-label', language === 'en' ? 'Atlas' : '图谱');
      listbox.tabIndex = 0;
      listbox.replaceChildren(groups);
      frag.append(listbox);
    } else {
      frag.append(...Array.from(groups.children));
    }
    const footer = document.createElement('footer');
    footer.className = 'atlas-picker-footer';
    const editionLink = getEditionLink?.();
    if (editionLink?.href && editionLink?.label) {
      const divider = document.createElement('div');
      divider.className = 'atlas-picker-divider';
      divider.setAttribute('role', 'separator');
      const link = document.createElement('a');
      link.className = 'atlas-picker-edition-link';
      link.href = editionLink.href;
      if (editionLink.title) link.title = editionLink.title;
      const text = document.createElement('span');
      text.textContent = editionLink.label;
      const arrow = document.createElement('span');
      arrow.className = 'atlas-picker-edition-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '↗';
      link.append(text, arrow);
      frag.append(divider);
      footer.append(link);
    }
    const footerActions = document.createElement('div');
    footerActions.className = 'atlas-picker-footer-actions';
    if (onImportAtlas) {
      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.className = 'atlas-picker-footer-btn';
      importBtn.textContent = language === 'en' ? 'Import…' : '导入图谱…';
      importBtn.addEventListener('click', () => {
        close();
        onImportAtlas();
      });
      footerActions.append(importBtn);
    }
    if (onOpenDirectory) {
      const directory = document.createElement('button');
      directory.type = 'button';
      directory.className = 'atlas-picker-footer-btn';
      const activeEntry = isSurfaceMode ? null : findEntryById(select.value);
      const count = Number(activeEntry?.regionCount);
      if (Number.isFinite(count) && count > 0) {
        directory.textContent = language === 'en'
          ? `Browse regions (${count})`
          : `浏览本图谱脑区（${count}）`;
      } else {
        directory.textContent = language === 'en' ? 'Atlas directory' : '图谱目录';
      }
      directory.addEventListener('click', () => {
        close();
        onOpenDirectory();
      });
      footerActions.append(directory);
    }
    if (footerActions.children.length) footer.append(footerActions);
    if (footer.children.length) frag.append(footer);

    panel.replaceChildren(frag);
    const selectedIdx = optionNodes.findIndex(node => node.dataset.value === select.value);
    highlightedIndex = selectedIdx >= 0 ? selectedIdx : (optionNodes.length ? 0 : -1);
    applyHighlightState({ scroll: false });
  }

  function applyHighlightState({ scroll = true } = {}) {
    optionNodes.forEach((node, idx) => {
      const active = idx === highlightedIndex;
      node.dataset.highlighted = String(active);
    });
    const current = optionNodes[highlightedIndex];
    if (current) {
      listbox.setAttribute('aria-activedescendant', current.id);
      if (scroll && typeof current.scrollIntoView === 'function') {
        current.scrollIntoView({ block: 'nearest' });
      }
    } else {
      listbox.removeAttribute('aria-activedescendant');
    }
  }

  function setHighlight(index, opts) {
    if (!optionNodes.length) return;
    highlightedIndex = (index + optionNodes.length) % optionNodes.length;
    applyHighlightState(opts);
  }

  function positionPanel() {
    if (!openState || !win) return;
    const rect = anchor().getBoundingClientRect();
    const viewW = win.innerWidth || document.documentElement.clientWidth || 1024;
    const viewH = win.innerHeight || document.documentElement.clientHeight || 720;
    if (preferAbove) panel.style.maxHeight = `${Math.max(0, rect.top - 18)}px`;
    const panelRect = panel.getBoundingClientRect();
    const panelW = panel.offsetWidth || panelRect.width || Math.min(312, viewW - 16);
    const panelH = panel.offsetHeight || panelRect.height || 320;
    const margin = 8;

    const origin = preferAbove ? rect.left + (rect.width - panelW) / 2 : rect.left;
    const left = Math.max(margin, Math.min(origin, viewW - panelW - margin));
    const spaceBelow = viewH - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    let top;
    if (preferAbove) {
      top = Math.max(margin, rect.top - panelH - 10);
    } else if (spaceBelow < Math.min(panelH, 220) && spaceAbove > spaceBelow) {
      top = Math.max(margin, rect.top - panelH - 8);
    } else {
      top = Math.max(margin, Math.min(rect.bottom + 8, viewH - panelH - margin));
    }

    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function commitSelection(nextId) {
    close({ restoreFocus: true });
    if (!nextId) return;
    const surface = getSurfaceModeState();
    if (surface?.mode === 'surface') surface.onSelectMode('volume');
    if (select.value === nextId) return;
    select.value = nextId;
    onTick();
    select.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
  }

  function open({ focusPanel = false } = {}) {
    if (openState) return;
    renderPanelOptions();
    if (!optionNodes.length) return;
    openState = true;
    panel.hidden = false;
    panel.dataset.open = 'true';
    trigger.setAttribute('aria-expanded', 'true');
    positionPanel();
    applyHighlightState({ scroll: true });
    onOpenChange(true);
    if (focusPanel) listbox.focus({ preventScroll: true });
  }

  function close({ restoreFocus = false } = {}) {
    if (!openState) return;
    openState = false;
    panel.hidden = true;
    delete panel.dataset.open;
    trigger.setAttribute('aria-expanded', 'false');
    onOpenChange(false);
    if (restoreFocus) anchor().focus({ preventScroll: true });
  }

  function toggle() {
    if (openState) close({ restoreFocus: false });
    else open({ focusPanel: true });
  }

  function sync() {
    renderTrigger();
    if (openState) {
      renderPanelOptions();
      positionPanel();
    }
  }

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggle();
  });

  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open({ focusPanel: true });
      if (event.key === 'ArrowDown') setHighlight(highlightedIndex + 1);
      if (event.key === 'ArrowUp') setHighlight(highlightedIndex - 1);
    } else if (event.key === 'Escape' && openState) {
      event.preventDefault();
      event.stopPropagation?.();
      close({ restoreFocus: true });
    }
  });

  function isTwoColumnGridActive() {
    const viewW = win?.innerWidth || document.documentElement?.clientWidth || 1024;
    return Boolean(preferAbove && viewW > 420);
  }

  function gridIndices() {
    const indices = [];
    optionNodes.forEach((node, idx) => {
      if (node.dataset.tissue !== 'white-matter') indices.push(idx);
    });
    return indices;
  }

  function moveVertical(delta) {
    if (!optionNodes.length) return;
    if (!isTwoColumnGridActive()) {
      setHighlight(highlightedIndex + delta);
      return;
    }
    const grid = gridIndices();
    const posInGrid = grid.indexOf(highlightedIndex);
    if (posInGrid >= 0) {
      const nextPos = posInGrid + delta * 2;
      if (nextPos >= 0 && nextPos < grid.length) {
        setHighlight(grid[nextPos]);
        return;
      }
      if (delta > 0 && grid.length < optionNodes.length) {
        setHighlight(grid.length);
        return;
      }
      if (delta < 0 && grid.length < optionNodes.length) {
        setHighlight(optionNodes.length - 1);
        return;
      }
      setHighlight(grid[(nextPos + grid.length) % grid.length]);
      return;
    }
    if (delta < 0 && highlightedIndex === grid.length && grid.length > 0) {
      setHighlight(grid[grid.length - 1]);
      return;
    }
    setHighlight(highlightedIndex + delta);
  }

  panel.addEventListener('keydown', (event) => {
    if (!openState) return;
    if (preferAbove && event.key !== 'Escape' && !listbox.contains(event.target)) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveVertical(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveVertical(-1);
    } else if (event.key === 'ArrowRight' && isTwoColumnGridActive()) {
      event.preventDefault();
      setHighlight(highlightedIndex + 1);
    } else if (event.key === 'ArrowLeft' && isTwoColumnGridActive()) {
      event.preventDefault();
      setHighlight(highlightedIndex - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setHighlight(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setHighlight(optionNodes.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const target = optionNodes[highlightedIndex];
      if (target?.dataset?.value) commitSelection(target.dataset.value);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation?.();
      close({ restoreFocus: true });
    } else if (event.key === 'Tab' && !preferAbove) {
      close({ restoreFocus: false });
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const needle = event.key.toLowerCase();
      const total = optionNodes.length;
      for (let offset = 1; offset <= total; offset++) {
        const idx = (highlightedIndex + offset) % total;
        if (optionNodes[idx].dataset.searchText?.startsWith(needle)) {
          setHighlight(idx);
          break;
        }
      }
    }
  });

  panel.addEventListener('focusout', event => {
    if (!preferAbove || !event.relatedTarget || anchor().contains(event.relatedTarget)) return;
    if (!panel.contains(event.relatedTarget)) close();
  });

  document.addEventListener('pointerdown', (event) => {
    if (!openState) return;
    if (panel.contains(event.target) || anchor().contains(event.target)) return;
    close({ restoreFocus: false });
  }, true);

  win?.addEventListener('resize', () => {
    if (openState) positionPanel();
  });

  select.addEventListener('change', () => sync());
  sync();

  return {
    isOpen: () => openState,
    open,
    close,
    toggle,
    sync,
  };
}
