const VIEW_LABELS = Object.freeze({
  solid: ['实体', 'Solid'],
  translucent: ['半透明', 'Translucent'],
  'axis-x': ['X 轴', 'X axis'],
  'axis-y': ['Y 轴', 'Y axis'],
  'axis-z': ['Z 轴', 'Z axis'],
  'subcortex-only': ['仅皮层下', 'Subcortex'],
  pial: ['折叠', 'Pial'],
  inflated: ['膨胀', 'Inflated'],
  flat: ['平摊', 'Flat'],
  glass: ['玻璃脑', 'Glass brain'],
  fibers: ['仅纤维', 'Fibers only'],
});

export const PROBE_AXIS_INDEX = Object.freeze({ 'axis-x': 0, 'axis-y': 1, 'axis-z': 2 });

const AXIS_TITLES = Object.freeze({
  'axis-x': [
    '选中 X 轴（左右）后拖动移动 · 再点取消',
    'Lock X axis (L–R) to drag · click again to unlock',
  ],
  'axis-y': [
    '选中 Y 轴（前后）后拖动移动 · 再点取消',
    'Lock Y axis (P–A) to drag · click again to unlock',
  ],
  'axis-z': [
    '选中 Z 轴（上下）后拖动移动 · 再点取消',
    'Lock Z axis (I–S) to drag · click again to unlock',
  ],
});

const NO_SUBCORTEX_MAP_REASON = Object.freeze([
  '当前脑图仅含皮层数据',
  'Cortex-only map (no subcortex)',
]);

const NO_SUBCORTEX_ATLAS_REASON = Object.freeze([
  '当前图谱仅含皮层分区',
  'Cortex-only atlas (no subcortex)',
]);

const NO_CORTEX_MAP_REASON = Object.freeze([
  '当前视图仅含皮层下数据',
  'Subcortical-only view (no cortical data)',
]);

const NO_FLAT_GEOMETRY_REASON = Object.freeze([
  '当前几何数据不含平摊表面',
  'Flatmap geometry unavailable',
]);

const FLAT_2D_REASON = Object.freeze([
  '平摊视图为二维皮层展开，不含皮层下透视',
  'Flatmap is a 2D cortical view without subcortical modes',
]);

function makeItem(value, disabled = false, reason = null, toggle = false) {
  return { value, disabled: Boolean(disabled), reason, toggle };
}

/**
 * Return stable button groups for the top-center 3D stage pill.
 *
 * Buttons stay in fixed positions across maps and atlases; unsupported options are
 * rendered disabled with explanatory tooltips rather than hidden so controls never jump.
 */
export function stageGroups(state) {
  if (!state) return [];
  const hasSubcortex = Boolean(state.hasSubcortex);
  const hasCortex = state.hasCortex !== false;
  const hasFlat = state.hasFlat !== false;
  switch (state.kind) {
    case 'maps': {
      const noSubcortex = !hasSubcortex;
      const noCortex = !hasCortex;
      const isFlat = state.shape === 'flat';
      const subModeDisabled = noSubcortex || isFlat;
      const subModeReason = isFlat
        ? FLAT_2D_REASON
        : (noSubcortex ? NO_SUBCORTEX_MAP_REASON : null);
      const flatDisabled = noCortex || !hasFlat;
      let flatReason = null;
      if (noCortex) flatReason = NO_CORTEX_MAP_REASON;
      else if (!hasFlat) flatReason = NO_FLAT_GEOMETRY_REASON;
      return [
        [
          makeItem('solid', noCortex, noCortex ? NO_CORTEX_MAP_REASON : null),
          makeItem('translucent', subModeDisabled, subModeReason),
          makeItem('subcortex-only', subModeDisabled, subModeReason),
        ],
        [
          makeItem('pial'),
          makeItem('inflated', noCortex, noCortex ? NO_CORTEX_MAP_REASON : null),
          makeItem('flat', flatDisabled, flatReason),
        ],
      ];
    }
    case 'volume': {
      const noSubcortex = !hasSubcortex;
      const reason = noSubcortex ? NO_SUBCORTEX_ATLAS_REASON : null;
      return [[
        makeItem('solid'),
        makeItem('translucent'),
        makeItem('subcortex-only', noSubcortex, reason),
      ]];
    }
    case 'tracts':
      return [[makeItem('glass'), makeItem('fibers')]];
    case 'probe': {
      const modes = [makeItem('solid'), makeItem('translucent')];
      if (!state.hasAxisLock) return [modes];
      const axes = Object.keys(PROBE_AXIS_INDEX).map(value => makeItem(value, false, null, true));
      return [modes, axes];
    }
    default:
      return [];
  }
}

export function createStageViewBar({ document, onSelect }) {
  const pill = document.createElement('div');
  pill.id = 'stageViewPill';
  pill.hidden = true;
  pill.setAttribute('role', 'group');
  document.querySelector('.spatial-app').append(pill);
  let layoutKey = '';

  function renderGroup(items, english) {
    const group = document.createElement('div');
    group.className = 'stage-view-group';
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.view = item.value;
      button.textContent = VIEW_LABELS[item.value][english ? 1 : 0];
      button.onclick = () => {
        if (button.disabled) return;
        if (item.toggle || button.getAttribute('aria-pressed') !== 'true') {
          onSelect(item.value);
        }
      };
      group.append(button);
    }
    return group;
  }

  return {
    sync(state, language) {
      const groups = stageGroups(state);
      const english = language === 'en';
      const structureKey = JSON.stringify([
        language,
        groups.map(group => group.map(item => item.value)),
      ]);
      // Rebuild DOM only when the mode or language changes so focus and layout stay rock-steady.
      if (layoutKey !== structureKey) {
        layoutKey = structureKey;
        pill.hidden = groups.length === 0;
        pill.setAttribute('aria-label', english ? '3D view' : '三维视图');
        pill.replaceChildren(...groups.map(items => renderGroup(items, english)));
      }
      if (!groups.length || !state) return;

      const itemsByValue = new Map();
      for (const group of groups) {
        for (const item of group) {
          itemsByValue.set(item.value, item);
        }
      }
      for (const button of pill.querySelectorAll('button')) {
        const value = button.dataset.view;
        const item = itemsByValue.get(value);
        const isDisabled = Boolean(item?.disabled);
        const active = item.toggle
          ? state.selectedAxis === PROBE_AXIS_INDEX[value]
          : value === state.displayMode || value === state.shape;
        const pressed = !isDisabled && active;
        button.disabled = isDisabled;
        button.setAttribute('aria-disabled', String(isDisabled));
        button.setAttribute('aria-pressed', String(pressed));
        if (isDisabled && item?.reason) {
          button.title = item.reason[english ? 1 : 0];
        } else if (AXIS_TITLES[value]) {
          button.title = AXIS_TITLES[value][english ? 1 : 0];
        } else {
          button.removeAttribute('title');
        }
      }
    },
  };
}
