import type { EbbClient } from '../ebb/client.js';
import {
  createObjectPreset,
  type ObjectDimensions,
  type ObjectPresetId,
} from '../geometry/egg-surface.js';
import {
  createDefaultPens,
  extractSvgColors,
  normalizeHexColor,
  type PenAssignmentConfig,
  type PenFillMode,
  type PenProfile,
} from '../pens/pens.js';
import type { EggViewer3D } from '../preview3d/egg-viewer.js';
import {
  processArtworkToJob,
  scaleMoveDurationMs,
  type ArtworkDocument,
  type ArtworkStroke,
  type FillMode,
  type ProcessedJob,
} from '../processing/pipeline.js';
import { buildAiSvgPrompt } from '../processing/ai-prompt.js';
import type { DetectionResult } from '../profiles/detect.js';
import { PROFILES } from '../profiles/profiles.js';
import type { EggBotConfigBundle } from '../profiles/config-io.js';
import {
  effectiveServoPositions,
  type MachineSettings,
} from '../profiles/machine-settings.js';
import {
  VirtualEggbotSimulator,
  formatDuration,
} from '../simulator/virtual-eggbot.js';
import { importSvg } from '../svg/import.js';
import {
  STROKE_FONTS,
  type StampKind,
  type StrokeFontId,
} from '../svg/stamps.js';
import {
  composeLayersToArtwork,
  createStampLayer,
  createSvgLayer,
  createTextLayer,
  moveLayer,
  type ArtworkLayer,
} from '../processing/layers.js';

export interface MainTabDeps {
  getSettings: () => MachineSettings;
  getSession: () => { result: DetectionResult; client: EbbClient } | null;
  onHardwareStateChanged?: () => void;
}

export interface MainTabController {
  element: HTMLElement;
  refreshConnectionState: () => void;
  onSettingsChanged: () => void;
  isPlotRunning: () => boolean;
  exportSessionState: () => Omit<EggBotConfigBundle, 'version' | 'machine'>;
  applySessionState: (bundle: EggBotConfigBundle) => void;
}

export function createMainTab(deps: MainTabDeps): MainTabController {
  const root = document.createElement('div');
  root.className = 'main-studio';

  // ── State ────────────────────────────────────────────────────────────────
  let dims: ObjectDimensions = createObjectPreset('chicken');
  const pens: PenProfile[] = createDefaultPens();
  let penConfig: PenAssignmentConfig = {
    singlePenMode: true,
    singlePenId: pens[0].id,
    colorMap: {},
  };
  let fillMode: FillMode = 'per-pen';
  let hatchAngleDeg = 45;
  let sphericalComp = true;
  let optimizeTravel = true;
  let artOffsetLon = 0;
  let artOffsetLat = 0;
  let artScalePct = 100;
  let artRotateDeg = 0;

  let layers: ArtworkLayer[] = [];
  let selectedLayerId: string | null = null;
  let artwork: ArtworkDocument = { width: 100, height: 60, strokes: [] };
  let artworkSourceLabel = 'No artwork loaded';
  let processedJob: ProcessedJob | null = null;
  let previewStep: 'projection' | 'simulator' = 'projection';

  let viewer: EggViewer3D | null = null;
  let viewerLoading = false;
  let simulator: VirtualEggbotSimulator | null = null;
  let simPlaying = false;
  let simSpeed = 5;
  let simLastTs = 0;
  let simRafId = 0;

  let plotRunning = false;
  let plotPaused = false;
  let plotAborted = false;
  let abortStopPromise: Promise<void> | null = null;
  let hardwareSpeed = 1;

  // ── Left Workflow Sidebar ────────────────────────────────────────────────
  const sidebar = document.createElement('aside');
  sidebar.className = 'studio-sidebar';

  sidebar.innerHTML = `
    <section class="card">
      <div class="card-header">
        <h2 class="card-title">1. Artwork</h2>
        <span class="pill-badge" data-role="svg-badge">Empty</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <label class="btn btn-primary btn-sm" style="cursor:pointer;">
          Load SVG
          <input type="file" accept=".svg,image/svg+xml" data-role="svg-input" hidden />
        </label>
        <button type="button" class="btn btn-sm" data-role="add-text">+ Text</button>
        <select class="select" data-role="stamp-select" style="width:auto;padding:4px 8px;">
          <option value="">+ Graphic…</option>
          <option value="star">★ Star</option>
          <option value="heart">♥ Heart</option>
          <option value="circle">◯ Circle</option>
          <option value="border">▢ Border</option>
          <option value="grid">▦ Grid</option>
        </select>
        <button type="button" class="btn btn-sm" data-role="ai-prompt">✨ AI Prompt</button>
        <button type="button" class="btn btn-sm" data-role="clear-art">Clear</button>
      </div>
      <div data-role="text-composer" style="display:none;gap:8px;flex-direction:column;">
        <div style="display:flex;gap:6px;">
          <input class="input" type="text" placeholder="Text to plot (e.g. HAPPY EASTER)" data-role="text-val" />
          <button type="button" class="btn btn-primary btn-sm" data-role="text-apply">Add</button>
        </div>
      </div>
      <div data-role="layers-panel" style="display:none;flex-direction:column;gap:8px;margin-top:4px;">
        <div class="field-label" style="display:flex;justify-content:space-between;align-items:center;">
          <span>Layers</span>
        </div>
        <div class="layers-list" data-role="layers-list"></div>
        <div class="layer-editor" data-role="layer-editor"></div>
      </div>
      <div style="border-top:1px solid var(--border-subtle);padding-top:8px;display:flex;flex-direction:column;gap:6px;">
        <span class="field-label" title="Transforms all layers together on the egg/sphere surface">All Layers · Surface Placement</span>
        <div class="grid-2" style="gap:8px;">
          <label class="field">
            <span class="field-label">Move X (°)</span>
            <input class="input mono" type="number" value="0" min="-180" max="180" step="5" data-role="art-x" />
          </label>
          <label class="field">
            <span class="field-label">Move Y (°)</span>
            <input class="input mono" type="number" value="0" min="-60" max="60" step="2" data-role="art-y" />
          </label>
          <label class="field">
            <span class="field-label">Scale (%)</span>
            <input class="input mono" type="number" value="100" min="10" max="250" step="5" data-role="art-scale" />
          </label>
          <label class="field">
            <span class="field-label">Rotate (°)</span>
            <input class="input mono" type="number" value="0" min="-180" max="180" step="5" data-role="art-rot" />
          </label>
        </div>
      </div>
      <p class="card-subtitle" data-role="svg-info">Import an SVG, add vector text, or drop a graphic stamp.</p>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">2. Egg / Ball Dimensions</h2>
      </div>
      <div class="grid-2">
        <label class="field">
          <span class="field-label">Preset</span>
          <select class="select" data-role="object-preset">
            <option value="chicken">Chicken Egg (57×43 mm)</option>
            <option value="duck">Duck Egg (68×48 mm)</option>
            <option value="sphere">Sphere / Ball (60 mm)</option>
            <option value="custom">Custom</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">Height (mm)</span>
          <input class="input mono" type="number" value="57" min="15" max="200" data-role="egg-height" />
        </label>
        <label class="field">
          <span class="field-label">Diameter (mm)</span>
          <input class="input mono" type="number" value="43" min="15" max="200" data-role="egg-diameter" />
        </label>
        <label class="field">
          <span class="field-label">Lat. Range (°)</span>
          <input class="input mono" type="number" value="55" min="10" max="85" data-role="lat-max" />
        </label>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" data-role="egg-flip" />
        <span>Flip egg 180° in mount</span>
      </label>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">3. Pens &amp; Colors</h2>
        <span class="pill-badge" data-role="pen-badge">0.4 mm</span>
      </div>
      <div class="grid-2">
        <label class="field">
          <span class="field-label">Primary Pen</span>
          <select class="select" data-role="primary-pen">
            ${pens.map((p) => `<option value="${p.id}">${p.name}</option>`).join('')}
          </select>
        </label>
        <label class="field">
          <span class="field-label">Tip Width (mm)</span>
          <input class="input mono" type="number" min="0.1" max="5" step="0.1" value="0.4" data-role="pen-tip" />
        </label>
        <label class="field">
          <span class="field-label">Pen Fill Algorithm</span>
          <select class="select" data-role="pen-fill">
            <option value="none">Outline Only</option>
            <option value="hatch">Parallel Hatch</option>
            <option value="cross-hatch" selected>Cross-Hatch</option>
            <option value="concentric">Concentric / Spiral</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">Hatch Angle (°)</span>
          <input class="input mono" type="number" min="0" max="180" step="15" value="45" data-role="hatch-angle" />
        </label>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" data-role="single-pen" checked />
        <span>Use single pen for all SVG colors</span>
      </label>
      <div data-role="color-map-list" style="display:flex;flex-direction:column;gap:6px;"></div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">4. Processing Algorithms</h2>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" checked data-role="spherical-comp" />
        <span>Spherical / egg distortion compensation</span>
      </label>
      <label class="checkbox-row">
        <input type="checkbox" checked data-role="travel-opt" />
        <span>Minimize pen-up travel (2-opt)</span>
      </label>
    </section>
  `;

  // ── Right 3D Viewport & Playback/Plot Bar ────────────────────────────────
  const viewport = document.createElement('section');
  viewport.className = 'studio-viewport';

  viewport.innerHTML = `
    <div class="viewport-toolbar">
      <div class="tab-switcher" role="tablist" aria-label="Preview step">
        <button type="button" class="tab-btn" role="tab" aria-selected="true" data-step="projection">
          1. Surface Projection
        </button>
        <button type="button" class="tab-btn" role="tab" aria-selected="false" data-step="simulator">
          2. Virtual Eggbot Simulator
        </button>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <span class="card-subtitle" data-role="est-time">Est. time: —</span>
        <button type="button" class="btn btn-sm" data-role="export-3d" disabled>Export 3D PNG</button>
        <button type="button" class="btn btn-sm" data-role="export-flat" disabled>Export Flat PNG</button>
      </div>
    </div>

    <div class="viewport-canvas" data-role="canvas-host">
      <div class="viewport-empty" data-role="empty-state">
        <h3>3D Egg &amp; Simulator Viewport</h3>
        <p>Load an SVG or add text/graphics on the left to preview its 3D projection and run the Virtual Eggbot Simulator.</p>
      </div>
    </div>

    <div class="playback-bar">
      <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:200px;">
        <button type="button" class="btn btn-sm" data-role="sim-play" disabled>▶ Simulate</button>
        <input type="range" min="0" max="100" value="0" data-role="sim-scrub" style="flex:1;max-width:160px;" disabled />
        <select class="select" data-role="sim-speed" style="width:auto;padding:4px 8px;">
          <option value="0.25">0.25×</option>
          <option value="1">1×</option>
          <option value="5" selected>5×</option>
          <option value="20">20×</option>
          <option value="50">50×</option>
        </select>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <label class="field" style="flex-direction:row;align-items:center;gap:6px;">
          <span class="field-label">Plot Speed</span>
          <input type="range" min="10" max="500" step="5" value="100" data-role="plot-speed" style="width:110px;" />
          <span class="pill-badge" data-role="plot-speed-val" style="min-width:48px;text-align:center;">1.00×</span>
        </label>
        <button type="button" class="btn btn-primary" data-role="plot-start" disabled>Send to Hardware</button>
        <button type="button" class="btn" data-role="plot-pause" disabled>Pause</button>
        <button type="button" class="btn btn-danger" data-role="plot-abort" disabled>Abort</button>
        <button type="button" class="btn" data-role="motors-disable" disabled>Disable Motors</button>
      </div>
    </div>
  `;

  // ── Element Refs ─────────────────────────────────────────────────────────
  const svgInput = sidebar.querySelector<HTMLInputElement>('[data-role="svg-input"]')!;
  const svgBadge = sidebar.querySelector<HTMLElement>('[data-role="svg-badge"]')!;
  const svgInfo = sidebar.querySelector<HTMLElement>('[data-role="svg-info"]')!;
  const addTextBtn = sidebar.querySelector<HTMLButtonElement>('[data-role="add-text"]')!;
  const textComposer = sidebar.querySelector<HTMLElement>('[data-role="text-composer"]')!;
  const textValEl = sidebar.querySelector<HTMLInputElement>('[data-role="text-val"]')!;
  const textApplyBtn = sidebar.querySelector<HTMLButtonElement>('[data-role="text-apply"]')!;
  const stampSelect = sidebar.querySelector<HTMLSelectElement>('[data-role="stamp-select"]')!;
  const aiPromptBtn = sidebar.querySelector<HTMLButtonElement>('[data-role="ai-prompt"]')!;
  const clearArtBtn = sidebar.querySelector<HTMLButtonElement>('[data-role="clear-art"]')!;
  const layersPanel = sidebar.querySelector<HTMLElement>('[data-role="layers-panel"]')!;
  const layersListEl = sidebar.querySelector<HTMLElement>('[data-role="layers-list"]')!;
  const layerEditorEl = sidebar.querySelector<HTMLElement>('[data-role="layer-editor"]')!;

  // ── AI Prompt Modal ──────────────────────────────────────────────────────
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.hidden = true;
  modal.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="Generate AI SVG Prompt">
      <div class="card-header">
        <div>
          <h2 class="card-title">AI SVG Prompt Generator</h2>
          <p class="card-subtitle">Edit your design request below, copy the prompt, and paste it into any AI chat to generate a plot-ready SVG.</p>
        </div>
        <button type="button" class="btn btn-sm" data-role="ai-close">Close</button>
      </div>
      <textarea class="modal-textarea" data-role="ai-textarea"></textarea>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" class="btn btn-primary" data-role="ai-copy">Copy Prompt</button>
      </div>
    </div>
  `;
  const aiTextarea = modal.querySelector<HTMLTextAreaElement>('[data-role="ai-textarea"]')!;
  const aiCopyBtn = modal.querySelector<HTMLButtonElement>('[data-role="ai-copy"]')!;
  const aiCloseBtn = modal.querySelector<HTMLButtonElement>('[data-role="ai-close"]')!;

  aiPromptBtn.addEventListener('click', () => {
    aiTextarea.value = buildAiSvgPrompt({
      dims,
      machine: deps.getSettings(),
      pens,
      singlePenMode: penConfig.singlePenMode,
      activePenId: penConfig.singlePenId,
      fillMode,
    });
    aiCopyBtn.textContent = 'Copy Prompt';
    modal.hidden = false;
  });

  aiCloseBtn.addEventListener('click', () => {
    modal.hidden = true;
  });

  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.hidden = true;
  });

  aiCopyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(aiTextarea.value);
      aiCopyBtn.textContent = 'Copied!';
    } catch {
      aiTextarea.select();
      aiCopyBtn.textContent = 'Selected (Ctrl/Cmd+C)';
    }
  });
  const artXEl = sidebar.querySelector<HTMLInputElement>('[data-role="art-x"]')!;
  const artYEl = sidebar.querySelector<HTMLInputElement>('[data-role="art-y"]')!;
  const artScaleEl = sidebar.querySelector<HTMLInputElement>('[data-role="art-scale"]')!;
  const artRotEl = sidebar.querySelector<HTMLInputElement>('[data-role="art-rot"]')!;

  const presetEl = sidebar.querySelector<HTMLSelectElement>('[data-role="object-preset"]')!;
  const eggHeightEl = sidebar.querySelector<HTMLInputElement>('[data-role="egg-height"]')!;
  const eggDiaEl = sidebar.querySelector<HTMLInputElement>('[data-role="egg-diameter"]')!;
  const latMaxEl = sidebar.querySelector<HTMLInputElement>('[data-role="lat-max"]')!;
  const eggFlipEl = sidebar.querySelector<HTMLInputElement>('[data-role="egg-flip"]')!;

  const primaryPenEl = sidebar.querySelector<HTMLSelectElement>('[data-role="primary-pen"]')!;
  const penTipEl = sidebar.querySelector<HTMLInputElement>('[data-role="pen-tip"]')!;
  const penFillEl = sidebar.querySelector<HTMLSelectElement>('[data-role="pen-fill"]')!;
  const penBadgeEl = sidebar.querySelector<HTMLElement>('[data-role="pen-badge"]')!;
  const singlePenEl = sidebar.querySelector<HTMLInputElement>('[data-role="single-pen"]')!;
  const colorMapList = sidebar.querySelector<HTMLElement>('[data-role="color-map-list"]')!;

  const hatchAngleEl = sidebar.querySelector<HTMLInputElement>('[data-role="hatch-angle"]')!;
  const sphericalCompEl = sidebar.querySelector<HTMLInputElement>('[data-role="spherical-comp"]')!;
  const travelOptEl = sidebar.querySelector<HTMLInputElement>('[data-role="travel-opt"]')!;

  const stepBtns = Array.from(viewport.querySelectorAll<HTMLButtonElement>('[data-step]'));
  const estTimeEl = viewport.querySelector<HTMLElement>('[data-role="est-time"]')!;
  const export3dBtn = viewport.querySelector<HTMLButtonElement>('[data-role="export-3d"]')!;
  const exportFlatBtn = viewport.querySelector<HTMLButtonElement>('[data-role="export-flat"]')!;
  const canvasHost = viewport.querySelector<HTMLElement>('[data-role="canvas-host"]')!;
  const simPlayBtn = viewport.querySelector<HTMLButtonElement>('[data-role="sim-play"]')!;
  const simScrubEl = viewport.querySelector<HTMLInputElement>('[data-role="sim-scrub"]')!;
  const simSpeedEl = viewport.querySelector<HTMLSelectElement>('[data-role="sim-speed"]')!;
  const plotSpeedEl = viewport.querySelector<HTMLInputElement>('[data-role="plot-speed"]')!;
  const plotSpeedValEl = viewport.querySelector<HTMLElement>('[data-role="plot-speed-val"]')!;
  const plotStartBtn = viewport.querySelector<HTMLButtonElement>('[data-role="plot-start"]')!;
  const plotPauseBtn = viewport.querySelector<HTMLButtonElement>('[data-role="plot-pause"]')!;
  const plotAbortBtn = viewport.querySelector<HTMLButtonElement>('[data-role="plot-abort"]')!;
  const motorsDisableBtn = viewport.querySelector<HTMLButtonElement>('[data-role="motors-disable"]')!;

  // ── 3D Viewer Lazy Loader ────────────────────────────────────────────────
  async function ensureViewer(): Promise<EggViewer3D | null> {
    if (viewer) return viewer;
    if (viewerLoading || typeof WebGLRenderingContext === 'undefined') return null;
    viewerLoading = true;
    try {
      const mod = await import('../preview3d/egg-viewer.js');
      viewer = mod.createEggViewer3D(canvasHost);
      viewer.setDimensions(dims, deps.getSettings().geometry);
      window.addEventListener('resize', () => viewer?.resize());
      return viewer;
    } catch {
      return null;
    } finally {
      viewerLoading = false;
    }
  }

  // ── Pipeline Rebuild ─────────────────────────────────────────────────────
  function rebuildPipeline(): void {
    stopSimulation();
    if (artwork.strokes.length === 0) {
      processedJob = null;
      simulator = null;
      estTimeEl.textContent = 'Est. time: —';
      simPlayBtn.disabled = true;
      simScrubEl.disabled = true;
      simScrubEl.value = '0';
      export3dBtn.disabled = true;
      exportFlatBtn.disabled = true;
      refreshConnectionState();
      return;
    }

    processedJob = processArtworkToJob(
      artwork,
      dims,
      pens,
      penConfig,
      {
        fillMode,
        hatchAngleDeg,
        overlapRatio: 0.2,
        sphericalCompensation: sphericalComp,
        optimizeTravel,
        firmwareHandlesInvert: deps.getSession()?.result.profileId === 'eieiai',
        transform: {
          offsetLonDeg: artOffsetLon,
          offsetLatDeg: artOffsetLat,
          scale: Math.max(0.1, artScalePct / 100),
          rotateDeg: artRotateDeg,
        },
      },
      deps.getSettings(),
    );

    simulator = new VirtualEggbotSimulator(processedJob, dims);
    simulator.setSpeed(simSpeed);
    const oob = processedJob.stats.outOfBoundsPoints;
    const oobText = oob > 0 ? ` · ⚠ ${oob} pts near chuck/tailstock` : '';
    estTimeEl.textContent = `Est. time: ${formatDuration(processedJob.stats.estimatedDurationMs)} · ${processedJob.stats.strokeCount} strokes${oobText}`;
    simPlayBtn.disabled = false;
    simScrubEl.disabled = false;
    simScrubEl.value = '0';
    export3dBtn.disabled = false;
    exportFlatBtn.disabled = false;
    refreshConnectionState();
    void renderCurrentPreview();
  }

  async function renderCurrentPreview(): Promise<void> {
    const v = await ensureViewer();
    if (!v || !processedJob) return;
    v.setDimensions(dims, deps.getSettings().geometry);
    if (previewStep === 'projection') {
      v.renderProjection(processedJob.projectedStrokes);
    } else if (simulator) {
      const s = simulator.getState();
      v.renderSimulation(
        s.drawnSegments,
        s.currentLonDeg,
        s.currentLatDeg,
        s.penDown,
        s.activePen?.color,
        s.activePen?.tipWidthMm,
      );
      simScrubEl.value = String(Math.round(s.progress * 100));
    }
  }

  function renderColorMapUI(): void {
    colorMapList.innerHTML = '';
    if (penConfig.singlePenMode) return;
    const colors = extractSvgColors(artwork.strokes);
    if (colors.length === 0) return;

    for (const c of colors) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;';
      const swatch = document.createElement('span');
      swatch.style.cssText = `width:14px;height:14px;border-radius:3px;background:${c};border:1px solid #475569;flex-shrink:0;`;
      const sel = document.createElement('select');
      sel.className = 'select';
      sel.innerHTML = pens
        .map((p) => `<option value="${p.id}">${p.name}</option>`)
        .join('');
      sel.value = penConfig.colorMap[c] ?? penConfig.singlePenId;
      sel.addEventListener('change', () => {
        penConfig.colorMap[c] = sel.value;
        rebuildPipeline();
      });
      row.append(swatch, sel);
      colorMapList.appendChild(row);
    }
  }

  // ── Artwork Events ───────────────────────────────────────────────────────
  svgInput.addEventListener('change', async () => {
    const file = svgInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    try {
      const bandW = Math.PI * dims.equatorDiameterMm;
      const res = importSvg(text, { objectWidthMm: bandW, tolerance: 0.08 });
      const strokes: ArtworkStroke[] = res.polylines.map((p) => {
        const first = p.points[0];
        const last = p.points[p.points.length - 1];
        const isClosed =
          p.points.length >= 3 &&
          Math.hypot(first.x - last.x, first.y - last.y) < 0.05;
        return {
          points: p.points,
          color: normalizeHexColor(p.strokeColor),
          closed: isClosed || p.fill !== null,
          filled: p.fill !== null,
        };
      });
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const s of strokes) {
        for (const pt of s.points) {
          if (pt.x < minX) minX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y > maxY) maxY = pt.y;
        }
      }
      if (!Number.isFinite(minX)) {
        minX = 0;
        minY = 0;
        maxX = 100;
        maxY = 60;
      }
      // Fit into drawable physical band (circumferenceMm x meridianArcMm) preserving 1:1 aspect ratio
      const spanW = Math.max(1, maxX - minX);
      const spanH = Math.max(1, maxY - minY);
      const circMm = Math.PI * dims.equatorDiameterMm;
      const latSpan = Math.max(10, dims.maxLatDeg - dims.minLatDeg);
      const arcMm = (dims.heightMm / 2) * ((latSpan * Math.PI) / 180) * 1.15;
      const targetAspect = circMm / Math.max(1, arcMm);
      const artAspect = spanW / spanH;

      let docW = spanW * 1.1;
      let docH = spanH * 1.1;
      if (artAspect > targetAspect) {
        docH = docW / targetAspect;
      } else {
        docW = docH * targetAspect;
      }
      const offX = (docW - spanW) / 2;
      const offY = (docH - spanH) / 2;
      const normalizedStrokes = strokes.map((s) => ({
        ...s,
        points: s.points.map((pt) => ({
          x: pt.x - minX + offX,
          y: pt.y - minY + offY,
        })),
      }));
      const svgLayer = createSvgLayer({
        name: file.name,
        width: docW,
        height: docH,
        strokes: normalizedStrokes,
      });
      // Replace any previous SVG base layer, or append if user already added overlays
      const existingSvgIdx = layers.findIndex((l) => l.kind === 'svg');
      if (existingSvgIdx >= 0) {
        layers[existingSvgIdx] = svgLayer;
      } else {
        layers.unshift(svgLayer);
      }
      selectedLayerId = svgLayer.id;
      syncArtworkFromLayers();
      renderLayersUI();
      svgInfo.textContent = `${strokes.length} paths imported from ${file.name}`;
      renderColorMapUI();
      rebuildPipeline();
    } catch (err) {
      svgInfo.textContent = err instanceof Error ? err.message : 'Failed to parse SVG';
    }
  });

  function syncArtworkFromLayers(): void {
    artwork = composeLayersToArtwork(layers, 100, 60);
    if (layers.length === 0) {
      svgBadge.textContent = 'Empty';
      artworkSourceLabel = 'No artwork loaded';
    } else {
      svgBadge.textContent = `${layers.length} layer${layers.length === 1 ? '' : 's'} · ${artwork.strokes.length} paths`;
      artworkSourceLabel = layers.map((l) => l.name).join(', ');
    }
  }

  function applyLayerChange(rebuildColors = false): void {
    syncArtworkFromLayers();
    if (rebuildColors) renderColorMapUI();
    rebuildPipeline();
  }

  function renderLayersUI(): void {
    if (layers.length === 0) {
      layersPanel.style.display = 'none';
      layersListEl.innerHTML = '';
      layerEditorEl.innerHTML = '';
      return;
    }
    layersPanel.style.display = 'flex';
    if (!layers.some((l) => l.id === selectedLayerId)) {
      selectedLayerId = layers[0].id;
    }

    layersListEl.innerHTML = layers
      .map((l, idx) => {
        const active = l.id === selectedLayerId ? ' is-selected' : '';
        const icon = l.kind === 'text' ? 'T' : l.kind === 'stamp' ? '★' : 'SVG';
        return `
          <div class="layer-row${active}" data-layer-id="${l.id}">
            <button type="button" class="btn btn-sm layer-eye" data-layer-action="toggle" title="${l.visible ? 'Hide layer' : 'Show layer'}">${l.visible ? '👁' : '—'}</button>
            <span class="layer-kind">${icon}</span>
            <span class="layer-name">${l.name.replace(/</g, '&lt;')}</span>
            <button type="button" class="btn btn-sm" data-layer-action="up" ${idx === 0 ? 'disabled' : ''} title="Move up">↑</button>
            <button type="button" class="btn btn-sm" data-layer-action="down" ${idx === layers.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
            <button type="button" class="btn btn-sm" data-layer-action="delete" title="Delete layer">×</button>
          </div>
        `;
      })
      .join('');

    layersListEl.querySelectorAll<HTMLElement>('.layer-row').forEach((row) => {
      const id = row.dataset.layerId!;
      row.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-layer-action]');
        if (!btn) {
          selectedLayerId = id;
          renderLayersUI();
          return;
        }
        const action = btn.dataset.layerAction;
        if (action === 'toggle') {
          const target = layers.find((l) => l.id === id);
          if (target) target.visible = !target.visible;
          renderLayersUI();
          applyLayerChange(true);
        } else if (action === 'up' || action === 'down') {
          layers = moveLayer(layers, id, action);
          renderLayersUI();
          applyLayerChange();
        } else if (action === 'delete') {
          layers = layers.filter((l) => l.id !== id);
          if (selectedLayerId === id) {
            selectedLayerId = layers[0]?.id ?? null;
          }
          renderLayersUI();
          applyLayerChange(true);
        }
      });
    });

    const sel = layers.find((l) => l.id === selectedLayerId);
    if (!sel) {
      layerEditorEl.innerHTML = '';
      return;
    }

    const penColorOptions = pens
      .map((p) => `<option value="${p.color}">${p.name} (${p.color})</option>`)
      .join('');

    if (sel.kind === 'text') {
      const fontOptions = STROKE_FONTS.map(
        (f) =>
          `<option value="${f.id}" ${sel.font === f.id ? 'selected' : ''}>${f.label}</option>`,
      ).join('');
      layerEditorEl.innerHTML = `
        <div class="field-label" style="margin-bottom:6px;">Selected Layer · Text</div>
        <div class="layer-editor-grid">
          <label class="field" style="grid-column:1/-1;">
            <span class="field-label">Text</span>
            <input class="input" type="text" value="${sel.text.replace(/"/g, '&quot;')}" data-edit="text" />
          </label>
          <label class="field">
            <span class="field-label">Font</span>
            <select class="select" data-edit="font">${fontOptions}</select>
          </label>
          <label class="field">
            <span class="field-label">Size</span>
            <input class="input mono" type="number" min="4" max="80" step="1" value="${sel.fontSize}" data-edit="fontSize" />
          </label>
          <label class="field" style="grid-column:1/-1;">
            <span class="field-label">Color</span>
            <div style="display:flex;gap:6px;align-items:center;">
              <input type="color" value="${sel.color}" data-edit="color" style="width:36px;height:28px;padding:0;border:none;background:none;cursor:pointer;" />
              <select class="select" data-edit="color-pen" style="flex:1;">
                <option value="">Custom / Pick pen…</option>
                ${penColorOptions}
              </select>
            </div>
          </label>
          <label class="field">
            <span class="field-label">X</span>
            <input class="input mono" type="number" step="2" value="${sel.x}" data-edit="x" />
          </label>
          <label class="field">
            <span class="field-label">Y</span>
            <input class="input mono" type="number" step="2" value="${sel.y}" data-edit="y" />
          </label>
          <label class="field">
            <span class="field-label">Rotate (°)</span>
            <input class="input mono" type="number" min="-180" max="180" step="5" value="${sel.rotateDeg}" data-edit="rotateDeg" />
          </label>
          <div class="field" style="justify-content:flex-end;">
            <span class="field-label">Mirror</span>
            <div style="display:flex;gap:10px;align-items:center;height:28px;">
              <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
                <input type="checkbox" ${sel.mirrorX ? 'checked' : ''} data-edit="mirrorX" /> H
              </label>
              <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
                <input type="checkbox" ${sel.mirrorY ? 'checked' : ''} data-edit="mirrorY" /> V
              </label>
            </div>
          </div>
        </div>
      `;
    } else if (sel.kind === 'stamp') {
      layerEditorEl.innerHTML = `
        <div class="field-label" style="margin-bottom:6px;">Selected Layer · Stamp</div>
        <div class="layer-editor-grid">
          <label class="field">
            <span class="field-label">Size</span>
            <input class="input mono" type="number" min="4" max="120" step="2" value="${Math.round(sel.size)}" data-edit="size" />
          </label>
          <label class="field">
            <span class="field-label">Rotate (°)</span>
            <input class="input mono" type="number" min="-180" max="180" step="5" value="${sel.rotateDeg}" data-edit="rotateDeg" />
          </label>
          <label class="field" style="grid-column:1/-1;">
            <span class="field-label">Color</span>
            <div style="display:flex;gap:6px;align-items:center;">
              <input type="color" value="${sel.color}" data-edit="color" style="width:36px;height:28px;padding:0;border:none;background:none;cursor:pointer;" />
              <select class="select" data-edit="color-pen" style="flex:1;">
                <option value="">Custom / Pick pen…</option>
                ${penColorOptions}
              </select>
            </div>
          </label>
          <label class="field">
            <span class="field-label">Center X</span>
            <input class="input mono" type="number" step="2" value="${Math.round(sel.cx)}" data-edit="cx" />
          </label>
          <label class="field">
            <span class="field-label">Center Y</span>
            <input class="input mono" type="number" step="2" value="${Math.round(sel.cy)}" data-edit="cy" />
          </label>
          <div class="field" style="grid-column:1/-1;flex-direction:row;gap:14px;align-items:center;">
            <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
              <input type="checkbox" ${sel.filled ? 'checked' : ''} data-edit="filled" /> Filled
            </label>
            <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
              <input type="checkbox" ${sel.mirrorX ? 'checked' : ''} data-edit="mirrorX" /> Mirror H
            </label>
            <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
              <input type="checkbox" ${sel.mirrorY ? 'checked' : ''} data-edit="mirrorY" /> Mirror V
            </label>
          </div>
        </div>
      `;
    } else {
      layerEditorEl.innerHTML = `
        <div class="field-label" style="margin-bottom:6px;">Selected Layer · SVG</div>
        <div class="layer-editor-grid">
          <label class="field">
            <span class="field-label">Scale (%)</span>
            <input class="input mono" type="number" min="10" max="250" step="5" value="${Math.round(sel.scale * 100)}" data-edit="scalePct" />
          </label>
          <label class="field">
            <span class="field-label">Rotate (°)</span>
            <input class="input mono" type="number" min="-180" max="180" step="5" value="${sel.rotateDeg}" data-edit="rotateDeg" />
          </label>
          <div class="field" style="grid-column:1/-1;flex-direction:row;gap:14px;align-items:center;">
            <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
              <input type="checkbox" ${sel.mirrorX ? 'checked' : ''} data-edit="mirrorX" /> Mirror H
            </label>
            <label style="display:flex;gap:4px;align-items:center;font-size:12px;">
              <input type="checkbox" ${sel.mirrorY ? 'checked' : ''} data-edit="mirrorY" /> Mirror V
            </label>
          </div>
        </div>
      `;
    }

    layerEditorEl.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-edit]').forEach((el) => {
      const prop = el.dataset.edit!;
      const handler = () => {
        if (prop === 'text' && sel.kind === 'text') {
          sel.text = el.value;
          sel.name = `Text: ${el.value.slice(0, 18) || '(empty)'}`;
          const nameSpan = layersListEl.querySelector(`.layer-row[data-layer-id="${sel.id}"] .layer-name`);
          if (nameSpan) nameSpan.textContent = sel.name;
          applyLayerChange();
        } else if (prop === 'font' && sel.kind === 'text') {
          sel.font = el.value as StrokeFontId;
          applyLayerChange();
        } else if (prop === 'fontSize' && sel.kind === 'text') {
          sel.fontSize = Math.max(4, Number(el.value) || 16);
          applyLayerChange();
        } else if (prop === 'color' && (sel.kind === 'text' || sel.kind === 'stamp')) {
          sel.color = el.value;
          applyLayerChange(true);
        } else if (prop === 'color-pen' && (sel.kind === 'text' || sel.kind === 'stamp')) {
          if (el.value) {
            sel.color = el.value;
            const colorInput = layerEditorEl.querySelector<HTMLInputElement>('[data-edit="color"]');
            if (colorInput) colorInput.value = el.value;
            applyLayerChange(true);
          }
        } else if (prop === 'x' && sel.kind === 'text') {
          sel.x = Number(el.value) || 0;
          applyLayerChange();
        } else if (prop === 'y' && sel.kind === 'text') {
          sel.y = Number(el.value) || 0;
          applyLayerChange();
        } else if (prop === 'size' && sel.kind === 'stamp') {
          sel.size = Math.max(4, Number(el.value) || 20);
          applyLayerChange();
        } else if (prop === 'cx' && sel.kind === 'stamp') {
          sel.cx = Number(el.value) || 0;
          applyLayerChange();
        } else if (prop === 'cy' && sel.kind === 'stamp') {
          sel.cy = Number(el.value) || 0;
          applyLayerChange();
        } else if (prop === 'filled' && sel.kind === 'stamp') {
          sel.filled = (el as HTMLInputElement).checked;
          applyLayerChange();
        } else if (prop === 'scalePct') {
          sel.scale = Math.max(0.1, (Number(el.value) || 100) / 100);
          applyLayerChange();
        } else if (prop === 'rotateDeg') {
          sel.rotateDeg = Number(el.value) || 0;
          applyLayerChange();
        } else if (prop === 'mirrorX') {
          sel.mirrorX = (el as HTMLInputElement).checked;
          applyLayerChange();
        } else if (prop === 'mirrorY') {
          sel.mirrorY = (el as HTMLInputElement).checked;
          applyLayerChange();
        }
      };
      el.addEventListener(el.tagName === 'SELECT' || (el as HTMLInputElement).type === 'checkbox' ? 'change' : 'input', handler);
    });
  }

  addTextBtn.addEventListener('click', () => {
    textComposer.style.display = textComposer.style.display === 'none' ? 'flex' : 'none';
    if (textComposer.style.display === 'flex') {
      textValEl.focus();
    }
  });

  textApplyBtn.addEventListener('click', () => {
    const val = textValEl.value.trim();
    if (!val) return;
    const pen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
    const layer = createTextLayer({
      text: val,
      font: 'sans',
      fontSize: 16,
      color: pen.color,
      x: 10,
      y: 22,
    });
    layers.push(layer);
    selectedLayerId = layer.id;
    syncArtworkFromLayers();
    renderLayersUI();
    renderColorMapUI();
    svgInfo.textContent = `Added text layer "${val}" — edit font, size, color & mirror below.`;
    textComposer.style.display = 'none';
    textValEl.value = '';
    rebuildPipeline();
  });

  stampSelect.addEventListener('change', () => {
    const kind = stampSelect.value as StampKind | '';
    if (!kind) return;
    const pen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
    const layer = createStampLayer({
      kind,
      cx: artwork.width / 2,
      cy: artwork.height / 2,
      size: Math.min(artwork.width, artwork.height) * 0.45,
      color: pen.color,
    });
    layers.push(layer);
    selectedLayerId = layer.id;
    syncArtworkFromLayers();
    renderLayersUI();
    renderColorMapUI();
    svgInfo.textContent = `Added ${kind} stamp layer`;
    stampSelect.value = '';
    rebuildPipeline();
  });

  clearArtBtn.addEventListener('click', () => {
    layers = [];
    selectedLayerId = null;
    syncArtworkFromLayers();
    renderLayersUI();
    svgInfo.textContent = 'Artwork cleared.';
    renderColorMapUI();
    rebuildPipeline();
  });

  [artXEl, artYEl, artScaleEl, artRotEl].forEach((el) =>
    el.addEventListener('input', () => {
      artOffsetLon = Number(artXEl.value) || 0;
      artOffsetLat = Number(artYEl.value) || 0;
      artScalePct = Math.max(10, Number(artScaleEl.value) || 100);
      artRotateDeg = Number(artRotEl.value) || 0;
      rebuildPipeline();
    }),
  );

  // ── Dimensions, Pen, & Algorithm Events ──────────────────────────────────
  presetEl.addEventListener('change', () => {
    const p = presetEl.value as ObjectPresetId;
    dims = { ...createObjectPreset(p), flip180: eggFlipEl.checked };
    eggHeightEl.value = String(dims.heightMm);
    eggDiaEl.value = String(dims.equatorDiameterMm);
    latMaxEl.value = String(dims.maxLatDeg);
    rebuildPipeline();
  });

  [eggHeightEl, eggDiaEl, latMaxEl, eggFlipEl].forEach((el) =>
    el.addEventListener('change', () => {
      const bound = Math.max(10, Math.min(85, Number(latMaxEl.value) || 55));
      dims = {
        ...dims,
        preset: el === eggFlipEl ? dims.preset : 'custom',
        heightMm: Math.max(15, Number(eggHeightEl.value) || 57),
        equatorDiameterMm: Math.max(15, Number(eggDiaEl.value) || 43),
        flip180: eggFlipEl.checked,
        minLatDeg: -bound,
        maxLatDeg: bound,
      };
      if (el !== eggFlipEl) presetEl.value = 'custom';
      rebuildPipeline();
    }),
  );

  primaryPenEl.addEventListener('change', () => {
    penConfig.singlePenId = primaryPenEl.value;
    const pen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
    penTipEl.value = String(pen.tipWidthMm);
    penFillEl.value = pen.fillMode;
    hatchAngleEl.value = String(pen.hatchAngleDeg);
    penBadgeEl.textContent = `${pen.tipWidthMm} mm`;
    rebuildPipeline();
  });

  penTipEl.addEventListener('change', () => {
    const pen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
    pen.tipWidthMm = Math.max(0.1, Number(penTipEl.value) || 0.4);
    penBadgeEl.textContent = `${pen.tipWidthMm} mm`;
    rebuildPipeline();
  });

  penFillEl.addEventListener('change', () => {
    const pen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
    pen.fillMode = penFillEl.value as PenFillMode;
    rebuildPipeline();
  });

  singlePenEl.addEventListener('change', () => {
    penConfig.singlePenMode = singlePenEl.checked;
    renderColorMapUI();
    rebuildPipeline();
  });

  hatchAngleEl.addEventListener('change', () => {
    const pen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
    pen.hatchAngleDeg = Number(hatchAngleEl.value) || 45;
    hatchAngleDeg = pen.hatchAngleDeg;
    rebuildPipeline();
  });

  sphericalCompEl.addEventListener('change', () => {
    sphericalComp = sphericalCompEl.checked;
    rebuildPipeline();
  });

  travelOptEl.addEventListener('change', () => {
    optimizeTravel = travelOptEl.checked;
    rebuildPipeline();
  });

  // ── Preview Step & Simulator Playback ────────────────────────────────────
  function selectStep(step: 'projection' | 'simulator'): void {
    previewStep = step;
    stepBtns.forEach((b) =>
      b.setAttribute('aria-selected', b.dataset.step === step ? 'true' : 'false'),
    );
    void renderCurrentPreview();
  }

  stepBtns.forEach((btn) =>
    btn.addEventListener('click', () => {
      selectStep(btn.dataset.step === 'simulator' ? 'simulator' : 'projection');
    }),
  );

  function stopSimulation(): void {
    simPlaying = false;
    cancelAnimationFrame(simRafId);
    simPlayBtn.textContent = '▶ Simulate';
  }

  function simLoop(ts: number): void {
    if (!simPlaying || !simulator) return;
    const dt = simLastTs > 0 ? Math.min(100, ts - simLastTs) : 16;
    simLastTs = ts;
    simulator.step(dt);
    void renderCurrentPreview();
    if (simulator.getState().finished) {
      stopSimulation();
      return;
    }
    simRafId = requestAnimationFrame(simLoop);
  }

  simPlayBtn.addEventListener('click', () => {
    if (!simulator) return;
    if (previewStep !== 'simulator') selectStep('simulator');
    if (simPlaying) {
      stopSimulation();
    } else {
      if (simulator.getState().finished) simulator.reset();
      simPlaying = true;
      simLastTs = 0;
      simPlayBtn.textContent = '⏸ Pause Sim';
      simRafId = requestAnimationFrame(simLoop);
    }
  });

  simScrubEl.addEventListener('input', () => {
    if (!simulator) return;
    if (previewStep !== 'simulator') selectStep('simulator');
    simulator.seek(Number(simScrubEl.value) / 100);
    void renderCurrentPreview();
  });

  simSpeedEl.addEventListener('change', () => {
    simSpeed = Number(simSpeedEl.value) || 5;
    simulator?.setSpeed(simSpeed);
  });

  plotSpeedEl.addEventListener('input', () => {
    const pct = Math.max(10, Math.min(500, Number(plotSpeedEl.value) || 100));
    hardwareSpeed = pct / 100;
    plotSpeedValEl.textContent = `${hardwareSpeed.toFixed(2)}×`;
  });

  function downloadDataUrl(url: string, filename: string): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  export3dBtn.addEventListener('click', () => {
    if (!viewer) return;
    downloadDataUrl(viewer.captureSnapshotDataUrl(), `eggbot-${previewStep}-3d.png`);
  });

  exportFlatBtn.addEventListener('click', () => {
    if (!viewer) return;
    downloadDataUrl(viewer.captureTextureDataUrl(), `eggbot-${previewStep}-flat.png`);
  });

  // ── Hardware Streaming (Plot / Pause / Abort) ────────────────────────────
  async function runHardwarePlot(): Promise<void> {
    const session = deps.getSession();
    if (!session || plotRunning) return;
    // Always recompile against the latest Settings (eggAxis swap, microstepping, invert)
    if (artwork.strokes.length > 0) {
      rebuildPipeline();
    }
    if (!processedJob) return;

    plotRunning = true;
    plotPaused = false;
    plotAborted = false;
    abortStopPromise = null;
    refreshConnectionState();
    deps.onHardwareStateChanged?.();

    const machine = deps.getSettings();
    const profile = PROFILES[session.result.profileId];
    const hasQm = profile.features.qm;
    const penDownVal = profile.pen.polarity === 'inverted' ? 1 : 0;
    const penUpVal = profile.pen.polarity === 'inverted' ? 0 : 1;
    let lastPenId: string | null = null;
    let sentM1 = 0;
    let sentM2 = 0;
    let unpacedCount = 0;

    async function queryQm(): Promise<{ busy: boolean; fifoNonEmpty: boolean }> {
      const res = await session!.client.send('QM');
      const parts = (res.lines[0] ?? '').split(',');
      const cmdBusy = (parts[1] ?? '0') !== '0';
      const m1Busy = (parts[2] ?? '0') !== '0';
      const m2Busy = (parts[3] ?? '0') !== '0';
      const fifo = (parts[4] ?? '0') !== '0';
      return { busy: cmdBusy || m1Busy || m2Busy || fifo, fifoNonEmpty: fifo };
    }

    async function waitForQueueRoom(): Promise<void> {
      if (!hasQm) return;
      while (!plotAborted) {
        const qm = await queryQm();
        if (!qm.fifoNonEmpty) return;
        await new Promise((r) => setTimeout(r, 30));
      }
    }

    async function waitForIdle(ignoreAbort = false): Promise<void> {
      if (!hasQm) return;
      while (ignoreAbort || !plotAborted) {
        const qm = await queryQm();
        if (!qm.busy) return;
        await new Promise((r) => setTimeout(r, 30));
      }
    }

    try {
      const servoPos = effectiveServoPositions(machine.servo);
      await session.client.configurePen(servoPos.up, servoPos.down);
      await session.client.send('EM,1,1');
      // Ensure pen starts UP at the configured endpoint (even if left down in Settings).
      await session.client.send(`SP,${penUpVal},${machine.servo.raiseDelayMs}`);
      await waitForIdle();

      // Query starting step offset (only on dialects supporting QS) so return-to-home
      // goes back to true (0,0) even if the user jogged in Settings first.
      let startM1 = 0;
      let startM2 = 0;
      if (profile.features.qs) {
        try {
          const qs = await session.client.send('QS');
          const parts = (qs.lines[0] ?? '').split(',');
          if (parts.length === 2) {
            const p1 = Number.parseInt(parts[0] ?? '0', 10);
            const p2 = Number.parseInt(parts[1] ?? '0', 10);
            if (Number.isFinite(p1) && Number.isFinite(p2)) {
              startM1 = p1;
              startM2 = p2;
            }
          }
        } catch {
          // Ignore QS read failures and fall back to relative (0,0).
        }
      }

      for (const cmd of processedJob.commands) {
        if (plotAborted) break;
        while (plotPaused && !plotAborted) {
          await new Promise((r) => setTimeout(r, 50));
        }
        if (plotAborted) break;

        if (hasQm && unpacedCount >= 4) {
          await waitForQueueRoom();
          unpacedCount = 0;
          if (plotAborted) break;
        }

        if (cmd.kind === 'pen') {
          if (cmd.down && lastPenId !== null && lastPenId !== cmd.pen.id) {
            // Pen swap pause
            await session.client.send(`SP,${penUpVal},${machine.servo.raiseDelayMs}`);
            await waitForIdle();
            plotPaused = true;
            svgInfo.textContent = `Swap pen to "${cmd.pen.name}" and click Resume.`;
            refreshConnectionState();
            while (plotPaused && !plotAborted) {
              await new Promise((r) => setTimeout(r, 50));
            }
            if (plotAborted) break;
          }
          lastPenId = cmd.pen.id;
          const ebbState = cmd.down ? penDownVal : penUpVal;
          await session.client.send(`SP,${ebbState},${cmd.delayMs}`);
          unpacedCount++;
        } else {
          const scaledDur = scaleMoveDurationMs(cmd.durationMs, hardwareSpeed);
          await session.client.send(`SM,${scaledDur},${cmd.m1},${cmd.m2}`);
          sentM1 += cmd.m1;
          sentM2 += cmd.m2;
          unpacedCount++;
        }
      }
      if (plotAborted && abortStopPromise) {
        await abortStopPromise;
      }
      if (
        plotAborted &&
        profile.features.json &&
        typeof session.client.sendJson === 'function'
      ) {
        await session.client.sendJson({ cmd: 'es.clear' }).catch(() => {});
      }
      await waitForQueueRoom();
      await session.client.send(`SP,${penUpVal},${machine.servo.raiseDelayMs}`);
      await waitForIdle();

      let curM1 = startM1 + sentM1;
      let curM2 = startM2 + sentM2;
      if (profile.features.qs) {
        try {
          const qs = await session.client.send('QS');
          const parts = (qs.lines[0] ?? '').split(',');
          if (parts.length === 2) {
            const p1 = Number.parseInt(parts[0] ?? '0', 10);
            const p2 = Number.parseInt(parts[1] ?? '0', 10);
            if (Number.isFinite(p1) && Number.isFinite(p2)) {
              curM1 = p1;
              curM2 = p2;
            }
          }
        } catch {
          // Fall back to tracked step totals.
        }
      }

      if (curM1 !== 0 || curM2 !== 0) {
        const maxSteps = Math.max(Math.abs(curM1), Math.abs(curM2));
        const returnDur = Math.max(150, Math.min(30000, Math.round(maxSteps * 1.5)));
        await session.client.send(`SM,${returnDur},${-curM1},${-curM2}`);
        await waitForIdle(true);
      }
      svgInfo.textContent = plotAborted
        ? 'Plot aborted — pen raised and returned to home (0,0).'
        : `Finished plotting ${artworkSourceLabel} — returned to home (0,0).`;
    } catch (err) {
      svgInfo.textContent = `Plot error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      plotRunning = false;
      plotPaused = false;
      abortStopPromise = null;
      refreshConnectionState();
      deps.onHardwareStateChanged?.();
    }
  }

  plotStartBtn.addEventListener('click', () => void runHardwarePlot());

  plotPauseBtn.addEventListener('click', () => {
    if (!plotRunning) return;
    plotPaused = !plotPaused;
    plotPauseBtn.textContent = plotPaused ? 'Resume' : 'Pause';
    const session = deps.getSession();
    if (plotPaused && session) {
      const upVal = PROFILES[session.result.profileId].pen.polarity === 'inverted' ? 0 : 1;
      void session.client.send(`SP,${upVal},${deps.getSettings().servo.raiseDelayMs}`);
    }
  });

  plotAbortBtn.addEventListener('click', () => {
    if (!plotRunning) return;
    plotAborted = true;
    plotPaused = false;
    const session = deps.getSession();
    if (session) {
      const profile = PROFILES[session.result.profileId];
      if (profile.features.es) {
        abortStopPromise = session.client
          .send('ES')
          .then(() => undefined)
          .catch(() => {});
      }
    }
    refreshConnectionState();
  });

  motorsDisableBtn.addEventListener('click', async () => {
    const session = deps.getSession();
    if (!session) return;
    try {
      await session.client.send('EM,0,0');
      svgInfo.textContent = 'Motors disabled (free to turn by hand).';
      deps.onHardwareStateChanged?.();
    } catch (err) {
      svgInfo.textContent = `Failed to disable motors: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  function refreshConnectionState(): void {
    const connected = deps.getSession() !== null;
    const hasJob = processedJob !== null && processedJob.commands.length > 0;
    plotStartBtn.disabled = !connected || !hasJob || plotRunning;
    plotPauseBtn.disabled = !plotRunning;
    plotPauseBtn.textContent = plotPaused ? 'Resume' : 'Pause';
    plotAbortBtn.disabled = !plotRunning;
    motorsDisableBtn.disabled = !connected;
  }

  root.append(sidebar, viewport, modal);
  refreshConnectionState();

  return {
    element: root,
    refreshConnectionState,
    isPlotRunning: () => plotRunning,
    onSettingsChanged: () => {
      if (artwork.strokes.length > 0 && !plotRunning) {
        rebuildPipeline();
      }
    },
    exportSessionState: () => ({
      pens: pens.map((p) => ({ ...p })),
      penConfig: {
        singlePenMode: penConfig.singlePenMode,
        singlePenId: penConfig.singlePenId,
        colorMap: { ...penConfig.colorMap },
      },
      objectDims: { ...dims },
      processing: {
        sphericalCompensation: sphericalComp,
        optimizeTravel,
        plotSpeedPct: Math.round(hardwareSpeed * 100),
      },
    }),
    applySessionState: (bundle: EggBotConfigBundle) => {
      dims = { ...bundle.objectDims };
      presetEl.value = dims.preset;
      eggHeightEl.value = String(dims.heightMm);
      eggDiaEl.value = String(dims.equatorDiameterMm);
      latMaxEl.value = String(dims.maxLatDeg);
      eggFlipEl.checked = Boolean(dims.flip180);

      pens.splice(0, pens.length, ...bundle.pens.map((p) => ({ ...p })));
      primaryPenEl.innerHTML = pens
        .map((p) => `<option value="${p.id}">${p.name}</option>`)
        .join('');
      penConfig = {
        singlePenMode: bundle.penConfig.singlePenMode,
        singlePenId: bundle.penConfig.singlePenId,
        colorMap: { ...bundle.penConfig.colorMap },
      };
      primaryPenEl.value = penConfig.singlePenId;
      singlePenEl.checked = penConfig.singlePenMode;
      const activePen = pens.find((p) => p.id === penConfig.singlePenId) ?? pens[0];
      if (activePen) {
        penTipEl.value = String(activePen.tipWidthMm);
        penFillEl.value = activePen.fillMode;
        hatchAngleEl.value = String(activePen.hatchAngleDeg);
        penBadgeEl.textContent = `${activePen.tipWidthMm} mm`;
      }

      sphericalComp = bundle.processing.sphericalCompensation;
      optimizeTravel = bundle.processing.optimizeTravel;
      sphericalCompEl.checked = sphericalComp;
      travelOptEl.checked = optimizeTravel;
      const pct = bundle.processing.plotSpeedPct;
      hardwareSpeed = pct / 100;
      plotSpeedEl.value = String(pct);
      plotSpeedValEl.textContent = `${hardwareSpeed.toFixed(2)}×`;

      renderColorMapUI();
      if (artwork.strokes.length > 0 && !plotRunning) {
        rebuildPipeline();
      }
    },
  };
}
