/**
 * Coordinate Probe Sphere UI & Single-Commit Decoding Controller.
 *
 * Implements the strict `idle -> hover -> preview -> commit / cancel` workflow:
 * - Dragging 3D monochrome axes, the center sphere, or voxel slices updates ONLY
 *   the floating ghost MNI badge and dashed preview overlays (zero worker calls).
 * - Releasing commits once, triggers a single race-guarded sphere decode in the
 *   Worker, and displays real-time Yeo 7/17 + NeuroStore 2026-11 sphere stats
 *   inside the familiar left `#coordinateProfile` card.
 */

import { parseCoordinateQuery } from './coordinate-search.js';
import { formatCoverage, positiveAssociations, safeEvidenceURL } from './region-analysis.js';

export const SPHERE_RADII_MM = Object.freeze([4, 6, 8, 10]);

export function formatMniTriplet(xyz) {
  if (!Array.isArray(xyz) || xyz.length !== 3) return '—';
  return xyz
    .map(value => {
      const rounded = Number(Number(value).toFixed(1));
      return Object.is(rounded, -0) ? '0.0' : rounded.toFixed(1);
    })
    .join(', ');
}

export function createCoordSphereController({ analysisClient, onStateChange = () => {} } = {}) {
  let requestSeq = 0;
  let preloadPromise = null;
  let indexReady = false;
  let radiusMm = 6;
  let scheme = 'yeo7';
  let status = 'idle';
  let result = null;
  let error = null;
  let progress = null;
  let committedXyz = null;

  function emit() {
    onStateChange(getState());
  }

  function getState() {
    return {
      status,
      radiusMm,
      scheme,
      indexReady,
      progress,
      result,
      error,
      committedXyz: committedXyz ? [...committedXyz] : null,
    };
  }

  function cancel() {
    requestSeq += 1;
    if (status === 'loading') {
      status = result ? 'ready' : 'idle';
      emit();
    }
  }

  function clear() {
    requestSeq += 1;
    committedXyz = null;
    result = null;
    error = null;
    progress = null;
    status = 'idle';
    emit();
  }

  function setScheme(nextScheme) {
    const normalized = nextScheme === 'yeo17' ? 'yeo17' : 'yeo7';
    if (normalized === scheme) return;
    scheme = normalized;
    emit();
  }

  function setRadius(nextRadiusMm, { recompute = true } = {}) {
    const numeric = Number(nextRadiusMm);
    if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 30) return false;
    if (numeric === radiusMm) return false;
    radiusMm = numeric;
    if (committedXyz && recompute) {
      commit(committedXyz);
    } else {
      emit();
    }
    return true;
  }

  async function commit(xyz) {
    if (!Array.isArray(xyz) || xyz.length !== 3 || !xyz.every(Number.isFinite)) return null;
    committedXyz = [...xyz];
    const token = ++requestSeq;
    error = null;
    if (!analysisClient?.decodeSphere) {
      status = 'unavailable';
      result = null;
      emit();
      return null;
    }

    status = 'loading';
    emit();

    try {
      if (!preloadPromise && analysisClient.preloadSphere) {
        preloadPromise = analysisClient
          .preloadSphere({
            onProgress: event => {
              if (token !== requestSeq) return;
              progress = event;
              emit();
            },
          })
          .catch(loadError => {
            preloadPromise = null;
            throw loadError;
          });
      }
      if (preloadPromise) await preloadPromise;
      if (token !== requestSeq) return null;
      indexReady = true;

      const decoded = await analysisClient.decodeSphere({
        xyz: [...committedXyz],
        radiusMm,
        schemes: ['yeo7', 'yeo17'],
      });
      if (token !== requestSeq) return null;

      result = decoded;
      status = 'ready';
      progress = null;
      emit();
      return decoded;
    } catch (decodeError) {
      if (token !== requestSeq) return null;
      result = null;
      error = decodeError;
      status = 'error';
      progress = null;
      emit();
      return null;
    }
  }

  return {
    commit,
    cancel,
    clear,
    setRadius,
    setScheme,
    get state() {
      return getState();
    },
  };
}

export function createCoordProbeUI({
  document,
  analysisClient,
  getLanguage = () => 'zh',
  onLocateCoordinate = () => false,
  onRadiusChange = () => {},
  onSchemeChange = () => {},
  onOpenCoordTable = () => {},
  onTick = () => {},
} = {}) {
  const isEnglish = () => getLanguage() === 'en';
  const label = (zh, en) => (isEnglish() ? en : zh);
  const make = (tag, className = '', text = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  let eligible = false;
  let previewXyz = null;

  // Floating ghost preview pill above the bottom dock.
  const dockStack = document.querySelector('.spatial-dock-stack') || document.body;
  const lensDock = document.getElementById('lensDock');
  const previewBadge = make('div', 'dock-substrip probe-preview-badge');
  previewBadge.id = 'probePreviewBadge';
  previewBadge.setAttribute('aria-live', 'polite');
  previewBadge.hidden = true;
  if (lensDock && lensDock.parentElement === dockStack) {
    dockStack.insertBefore(previewBadge, lensDock);
  } else {
    dockStack.append(previewBadge);
  }

  // Interactive sphere controls + live decode panel inside #coordinateProfile.
  const coordinateProfile = document.getElementById('coordinateProfile');
  const coordinateHeading = coordinateProfile?.querySelector('.coordinate-heading') || null;
  const coordinateNearby = document.getElementById('coordinateNearby');
  const sphereHost = make('div', 'coord-sphere-panel');
  sphereHost.id = 'coordSpherePanel';
  sphereHost.hidden = true;

  const coordInputForm = make('form', 'coord-sphere-input-row');
  const hemiBadge = make('span', 'coord-sphere-hemi');
  hemiBadge.id = 'coordSphereHemi';
  const coordInput = make('input', 'coord-sphere-input');
  coordInput.id = 'coordSphereInput';
  coordInput.type = 'text';
  coordInput.spellcheck = false;
  coordInput.autocomplete = 'off';
  const coordGoBtn = make('button', 'quiet coord-sphere-go');
  coordGoBtn.type = 'submit';
  coordInputForm.append(hemiBadge, coordInput, coordGoBtn);

  const inputHint = make('p', 'coord-sphere-error');
  inputHint.hidden = true;

  const radiusRow = make('div', 'coord-sphere-radius-row');
  const radiusLabel = make('span', 'coord-sphere-label');
  const radiusSeg = make('div', 'coord-sphere-seg');
  radiusSeg.setAttribute('role', 'group');
  const batchBtn = make('button', 'quiet coord-sphere-batch');
  batchBtn.id = 'coordSphereBatchBtn';
  batchBtn.type = 'button';
  batchBtn.hidden = true;
  batchBtn.onclick = () => onOpenCoordTable();
  radiusRow.append(radiusLabel, radiusSeg);
  if (coordinateHeading) {
    coordinateHeading.append(batchBtn);
  } else {
    radiusRow.append(batchBtn);
  }

  const decodeBox = make('div', 'coord-sphere-decode');
  sphereHost.append(coordInputForm, inputHint, radiusRow, decodeBox);

  if (coordinateProfile) {
    if (coordinateNearby && coordinateNearby.parentElement === coordinateProfile) {
      coordinateProfile.insertBefore(sphereHost, coordinateNearby);
    } else {
      coordinateProfile.append(sphereHost);
    }
  }

  const controller = createCoordSphereController({
    analysisClient,
    onStateChange: renderDecodeBox,
  });

  let committedPoint = null;
  let lastHintKind = null;

  function formatCommittedShort(xyz) {
    if (!Array.isArray(xyz) || xyz.length < 3) return '';
    return `(${xyz.slice(0, 3).map(v => Number(v).toFixed(1)).join(', ')})`;
  }

  function showInputHint(kind) {
    lastHintKind = kind;
    const shown = formatCommittedShort(committedPoint);
    if (kind === 'dirty' && shown) {
      inputHint.textContent = label(
        `尚未定位 · 当前结果仍对应 ${shown}（按回车或点“定位”更新）`,
        `Not applied · results still show ${shown} (press Enter or Go)`,
      );
      inputHint.hidden = false;
      return;
    }
    if (kind === 'invalid') {
      inputHint.textContent = label(
        shown
          ? `请输入三个有效 MNI152 毫米坐标（如 -42, 18, 24）；当前结果仍对应 ${shown}。`
          : '请输入三个有效 MNI152 毫米坐标（如 -42, 18, 24）。',
        shown
          ? `Enter three finite MNI152 mm numbers (e.g. -42, 18, 24); results still show ${shown}.`
          : 'Enter three finite MNI152 mm numbers (e.g. -42, 18, 24).',
      );
      inputHint.hidden = false;
      return;
    }
    if (kind === 'bounds') {
      inputHint.textContent = label(
        shown
          ? `坐标超出当前图谱范围；当前结果仍对应 ${shown}。`
          : '坐标超出当前图谱范围。',
        shown
          ? `Coordinate is outside atlas bounds; results still show ${shown}.`
          : 'Coordinate is outside atlas bounds.',
      );
      inputHint.hidden = false;
      return;
    }
    lastHintKind = null;
    inputHint.hidden = true;
  }

  function syncDirtyInputNotice() {
    if (!eligible || !committedPoint) {
      showInputHint(null);
      return;
    }
    const committedText = formatMniTriplet(committedPoint);
    if (coordInput.value.trim() !== committedText) {
      showInputHint('dirty');
    } else {
      showInputHint(null);
    }
  }

  coordInput.oninput = () => {
    syncDirtyInputNotice();
  };
  coordInputForm.onsubmit = event => {
    event.preventDefault();
    const parsed = parseCoordinateQuery(coordInput.value);
    if (parsed.kind !== 'coordinate') {
      showInputHint('invalid');
      return;
    }
    const ok = onLocateCoordinate(parsed.point);
    if (!ok) {
      showInputHint('bounds');
      return;
    }
    showInputHint(null);
  };

  function updateHemisphereBadge(xyz) {
    if (!Array.isArray(xyz) || !Number.isFinite(xyz[0])) {
      hemiBadge.hidden = true;
      return;
    }
    hemiBadge.hidden = false;
    if (xyz[0] <= -2) hemiBadge.textContent = label('左半球', 'L');
    else if (xyz[0] >= 2) hemiBadge.textContent = label('右半球', 'R');
    else hemiBadge.textContent = label('中线', 'Mid');
  }

  function renderRadiusButtons() {
    const activeRadius = controller.state.radiusMm;
    radiusLabel.textContent = label('球半径', 'Radius');
    radiusSeg.setAttribute('aria-label', label('球体解码半径', 'Sphere radius'));
    radiusSeg.replaceChildren();
    for (const radius of SPHERE_RADII_MM) {
      const pressed = radius === activeRadius;
      const btn = make(
        'button',
        pressed ? 'coord-sphere-seg-btn active' : 'coord-sphere-seg-btn',
        `${radius} mm`,
      );
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(pressed));
      btn.onclick = () => {
        if (controller.setRadius(radius)) {
          onTick();
          onRadiusChange(radius);
          renderRadiusButtons();
        }
      };
      radiusSeg.append(btn);
    }
    coordGoBtn.textContent = label('定位', 'Go');
    coordInput.setAttribute('aria-label', label('输入 MNI152 坐标 (mm)', 'MNI152 coordinates (mm)'));
    coordInput.placeholder = '-42, 18, 24';
    batchBtn.textContent = label('批量坐标表', 'Batch Table');
    batchBtn.title = label('打开论文 MNI 坐标表批量 3D 投影', 'Batch-project paper MNI coordinate table');
    updateHemisphereBadge(controller.state.committedXyz);
  }

  function renderPreviewBadge() {
    if (!previewXyz) {
      previewBadge.hidden = true;
      return;
    }
    previewBadge.replaceChildren();
    const dot = make('span', 'probe-preview-dot');
    dot.setAttribute('aria-hidden', 'true');
    const coords = formatMniTriplet(previewXyz);
    const text = label(
      `预览坐标 MNI ${coords} mm · 松手确认落点 · Esc 取消`,
      `Preview MNI ${coords} mm · Release to commit · Esc cancels`,
    );
    previewBadge.append(dot, make('span', '', text));
    previewBadge.hidden = false;
  }

  function renderDecodeBox(state = controller.state) {
    if (!eligible) {
      sphereHost.hidden = true;
      batchBtn.hidden = true;
      if (coordinateProfile) delete coordinateProfile.dataset.sphereActive;
      return;
    }
    sphereHost.hidden = false;
    batchBtn.hidden = false;
    if (coordinateProfile) coordinateProfile.dataset.sphereActive = 'true';
    renderRadiusButtons();
    decodeBox.replaceChildren();

    if (state.status === 'idle') return;
    if (state.status === 'unavailable') {
      decodeBox.append(
        make(
          'p',
          'coord-sphere-note',
          label('请通过本地 HTTP 服务打开以启用实时球体解码。', 'Serve over HTTP(S) for live sphere decoding.'),
        ),
      );
      return;
    }

    if (state.status === 'loading') {
      const msg = state.indexReady
        ? label('正在计算球内网络与文献解码…', 'Decoding sphere networks & studies…')
        : label('首次使用，正在载入 2.8 MB 文献与 Yeo 索引…', 'Loading 2.8 MB NeuroStore & Yeo index…');
      decodeBox.append(make('p', 'coord-sphere-note', msg));
      if (!state.indexReady) {
        const bar = make('progress', 'coord-sphere-progress');
        if (state.progress?.total > 0) {
          bar.max = state.progress.total;
          bar.value = state.progress.loaded || 0;
        }
        decodeBox.append(bar);
      }
      return;
    }

    if (state.status === 'error') {
      decodeBox.append(
        make(
          'p',
          'coord-sphere-error',
          label(
            `球体解码暂不可用：${state.error?.message || '请重试'}`,
            `Sphere decode unavailable: ${state.error?.message || 'please retry'}`,
          ),
        ),
      );
      return;
    }

    const decoded = state.result;
    if (!decoded) return;

    // 1. Sphere Functional Network Breakdown (Yeo 7 / Yeo 17).
    const netSection = make('section', 'coord-sphere-sec');
    const netHead = make('div', 'coord-sphere-sec-head');
    netHead.append(make('h3', '', label(`球内网络 (${decoded.radiusMm} mm)`, `Sphere Networks (${decoded.radiusMm} mm)`)));
    const schemeToggle = make('div', 'coord-sphere-mini-toggle');
    for (const key of ['yeo7', 'yeo17']) {
      const active = state.scheme === key;
      const btn = make(
        'button',
        active ? 'coord-sphere-mini-btn active' : 'coord-sphere-mini-btn',
        key === 'yeo7' ? 'Yeo 7' : 'Yeo 17',
      );
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(active));
      btn.onclick = () => {
        onTick();
        controller.setScheme(key);
        onSchemeChange(key);
      };
      schemeToggle.append(btn);
    }
    netHead.append(schemeToggle);
    netSection.append(netHead);

    const netData = decoded.networks?.[state.scheme];
    if (netData) {
      const centerNet = netData.centerNetwork;
      const centerText = centerNet
        ? (isEnglish() ? centerNet.name_en : centerNet.name_zh)
        : label('未映射（皮层下/白质/边界）', 'Unmapped (subcortex / WM / edge)');
      netSection.append(
        make('p', 'coord-sphere-center-net', `${label('中心体素', 'Center voxel')}: ${centerText}`),
      );

      const allOverlaps = netData.overlaps || [];
      const shownOverlaps = allOverlaps.slice(0, 5);
      const hiddenOverlaps = allOverlaps.slice(5);
      const list = make('ul', 'analysis-networks coord-sphere-nets');
      for (const row of shownOverlaps) {
        const li = make('li', 'analysis-network-row');
        const head = make('div', 'analysis-network-head');
        const nameWrap = make('span', 'analysis-network-name');
        const swatch = make('i', 'analysis-network-swatch');
        swatch.style.backgroundColor = row.color || '#64748b';
        swatch.setAttribute('aria-hidden', 'true');
        nameWrap.append(swatch, document.createTextNode(isEnglish() ? row.name_en : row.name_zh));
        head.append(nameWrap, make('span', 'analysis-network-value', formatCoverage(row.fraction)));
        const bar = make('span', 'analysis-network-bar');
        const fill = make('i', 'analysis-network-fill');
        fill.style.width = `${Math.max(1.5, Math.min(100, row.fraction * 100)).toFixed(1)}%`;
        fill.style.backgroundColor = row.color || '#64748b';
        bar.append(fill);
        li.append(head, bar);
        list.append(li);
      }
      if (hiddenOverlaps.length > 0) {
        const restFraction = hiddenOverlaps.reduce(
          (sum, row) => sum + (Number.isFinite(row.fraction) ? row.fraction : 0),
          0,
        );
        if (restFraction > 0) {
          const li = make('li', 'analysis-network-row coord-sphere-unmapped');
          const head = make('div', 'analysis-network-head');
          head.append(
            make(
              'span',
              'analysis-network-name',
              label(`其余 ${hiddenOverlaps.length} 个网络`, `${hiddenOverlaps.length} other networks`),
            ),
            make('span', 'analysis-network-value', formatCoverage(restFraction)),
          );
          li.append(head);
          list.append(li);
        }
      }
      if (netData.unmappedFraction > 0.005) {
        const li = make('li', 'analysis-network-row coord-sphere-unmapped');
        const head = make('div', 'analysis-network-head');
        head.append(
          make('span', 'analysis-network-name', label('未映射体素', 'Unmapped voxels')),
          make('span', 'analysis-network-value', formatCoverage(netData.unmappedFraction)),
        );
        li.append(head);
        list.append(li);
      }
      netSection.append(list);
    }
    decodeBox.append(netSection);

    // 2. Sphere NeuroStore 2026-11 Functional Decoding.
    const funcSection = make('section', 'coord-sphere-sec');
    const func = decoded.functional;
    funcSection.append(
      make('h3', '', label('球内文献功能解码 (NeuroStore)', 'Sphere Literature Decoding')),
    );
    const metaLine = label(
      `${func.roiStudies} 项研究 · ${func.coordHits} 个峰值`,
      `${func.roiStudies} studies · ${func.coordHits} peaks`,
    );
    funcSection.append(make('p', 'coord-sphere-meta', metaLine));

    if (func.lowPower) {
      funcSection.append(
        make(
          'p',
          'coord-sphere-warn',
          label(
            '研究不足 15 项，统计效力偏低；可切换至 8–10 mm 球半径。',
            'Low power (<15 studies). Try increasing radius to 8–10 mm.',
          ),
        ),
      );
    }

    const topTerms = positiveAssociations(func.rankings, { alpha: func.alpha, limit: 5 });
    if (topTerms.length) {
      const termList = make('ul', 'coord-sphere-terms');
      for (const term of topTerms) {
        const li = make('li');
        const termLabel = isEnglish() ? term.concept_name : (term.name_zh || term.concept_name);
        li.append(
          make('span', '', termLabel),
          make('strong', '', `z = ${term.z_association_raw.toFixed(2)}`),
        );
        termList.append(li);
      }
      funcSection.append(termList);
    } else {
      funcSection.append(
        make(
          'p',
          'coord-sphere-note',
          label('当前球体内暂无通过双 FDR 校正的正向功能关联。', 'No dual-FDR significant positive concepts in this sphere.'),
        ),
      );
    }

    if (func.topStudies?.length) {
      const details = make('details', 'analysis-evidence coord-sphere-studies');
      const sum = make('summary');
      sum.append(
        make('span', '', label('球内代表文献', 'Representative Studies')),
        make('span', 'disclosure-meta', String(func.topStudies.length)),
      );
      details.append(sum);
      const ol = make('ol');
      for (const study of func.topStudies) {
        const li = make('li');
        const title = study.title || `Study ${study.study_id}`;
        const href = safeEvidenceURL(study.url);
        if (href) {
          const anchor = make('a', '', title);
          anchor.href = href;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          li.append(anchor);
        } else {
          li.append(document.createTextNode(title));
        }
        const bib = [study.authors, study.publication].filter(Boolean).join(' · ');
        if (bib) li.append(make('span', 'analysis-bibliography', bib));
        ol.append(li);
      }
      details.append(ol);
      funcSection.append(details);
    }

    funcSection.append(
      make(
        'p',
        'control-note',
        label(
          '仅对当前球内 41 项概念做双重 BH-FDR；跨坐标探索未作全脑空间校正。',
          'Dual BH-FDR corrects across 41 concepts within this sphere only; no whole-brain spatial correction across moves.',
        ),
      ),
    );

    decodeBox.append(funcSection);
  }

  return {
    showPreview(xyz) {
      previewXyz = Array.isArray(xyz) ? [...xyz] : null;
      renderPreviewBadge();
    },
    clearPreview() {
      if (!previewXyz) return;
      previewXyz = null;
      renderPreviewBadge();
    },
    setRadius(radiusMm, { recompute = true } = {}) {
      const changed = controller.setRadius(radiusMm, { recompute });
      if (changed) renderRadiusButtons();
      return changed;
    },
    setScheme(nextScheme) {
      controller.setScheme(nextScheme);
    },
    commit(xyz, { eligible: nextEligible = true } = {}) {
      previewXyz = null;
      renderPreviewBadge();
      eligible = Boolean(nextEligible);
      if (!eligible || !Array.isArray(xyz)) {
        committedPoint = null;
        sphereHost.hidden = true;
        batchBtn.hidden = true;
        if (coordinateProfile) delete coordinateProfile.dataset.sphereActive;
        showInputHint(null);
        controller.clear();
        return;
      }
      committedPoint = [...xyz];
      sphereHost.hidden = false;
      batchBtn.hidden = false;
      if (coordinateProfile) coordinateProfile.dataset.sphereActive = 'true';
      coordInput.value = formatMniTriplet(xyz);
      updateHemisphereBadge(xyz);
      showInputHint(null);
      controller.commit(xyz);
    },
    clear() {
      previewXyz = null;
      committedPoint = null;
      eligible = false;
      renderPreviewBadge();
      sphereHost.hidden = true;
      batchBtn.hidden = true;
      if (coordinateProfile) delete coordinateProfile.dataset.sphereActive;
      showInputHint(null);
      controller.clear();
    },
    setLanguage() {
      renderPreviewBadge();
      if (eligible) {
        updateHemisphereBadge(committedPoint);
        renderDecodeBox();
        if (lastHintKind) showInputHint(lastHintKind);
      }
    },
    get radiusMm() {
      return controller.state.radiusMm;
    },
    get state() {
      return {
        ...controller.state,
        eligible,
        previewXyz: previewXyz ? [...previewXyz] : null,
      };
    },
  };
}
