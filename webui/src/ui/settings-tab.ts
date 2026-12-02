import type { EbbClient } from '../ebb/client.js';
import type { DetectionResult } from '../profiles/detect.js';
import {
  MICROSTEPPING_OPTIONS,
  createMachineGeometryPreset,
  degreesToSteps,
  effectiveServoPositions,
  microstepsPerRev,
  resolveAxisMapping,
  stepsToDegrees,
  type AxisId,
  type ChassisPresetId,
  type MachineSettings,
  type Microstepping,
  type MotorSettings,
} from '../profiles/machine-settings.js';
import { PROFILES } from '../profiles/profiles.js';

export interface SettingsTabDeps {
  getSettings: () => MachineSettings;
  onSettingsChange: (next: MachineSettings) => void;
  getSession: () => { result: DetectionResult; client: EbbClient } | null;
  onConnectClick?: () => void;
  onDisconnectClick?: () => void;
}

export interface DeviceLiveStatus {
  state?: string;
  motorsEnabled: boolean;
  penDown: boolean;
  eggSteps: number;
  armSteps: number;
}

export interface SettingsTabController {
  element: HTMLElement;
  refreshConnectionState: () => void;
  syncSettingsUI: () => void;
  syncFromDeviceStatus: (status: DeviceLiveStatus) => void;
}

type JogIncrement =
  | { kind: 'steps'; value: number; label: string }
  | { kind: 'degrees'; value: number; label: string };

const JOG_INCREMENTS: JogIncrement[] = [
  { kind: 'steps', value: 1, label: '1 step' },
  { kind: 'steps', value: 10, label: '10 steps' },
  { kind: 'degrees', value: 1, label: '1°' },
  { kind: 'degrees', value: 5, label: '5°' },
  { kind: 'degrees', value: 45, label: '45°' },
  { kind: 'degrees', value: 360, label: '360°' },
];

export function createSettingsTab(deps: SettingsTabDeps): SettingsTabController {
  const root = document.createElement('div');
  root.className = 'settings-layout';

  let eggSteps = 0;
  let armSteps = 0;
  let motorsEnabled = false;
  let penIsDown = false;
  let selectedIncrementIdx = 3; // 5 deg default
  let statusNotice = '';

  // ── 1. Connection & Axis Assignment Card ─────────────────────────────────
  const connCard = document.createElement('section');
  connCard.className = 'card';
  connCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Hardware Connection</h2>
        <p class="card-subtitle">EggBot (EBB) &amp; EggDuino via WebSerial</p>
      </div>
      <span class="pill-badge" data-role="conn-badge">Disconnected</span>
    </div>
    <div data-role="conn-details" class="card-subtitle">No device connected.</div>
    <label class="field">
      <span class="field-label">Motor Axis Wiring</span>
      <select class="select" data-role="axis-wiring">
        <option value="motor1">Motor 1 = Egg Rotation · Motor 2 = Pen Arm (Standard)</option>
        <option value="motor2">Motor 2 = Egg Rotation · Motor 1 = Pen Arm (Swapped)</option>
      </select>
    </label>
  `;

  const connBadge = connCard.querySelector<HTMLElement>('[data-role="conn-badge"]')!;
  const connDetails = connCard.querySelector<HTMLElement>('[data-role="conn-details"]')!;
  const axisWiringEl = connCard.querySelector<HTMLSelectElement>('[data-role="axis-wiring"]')!;

  axisWiringEl.addEventListener('change', () => {
    const cur = deps.getSettings();
    const eggAxis: AxisId = axisWiringEl.value === 'motor2' ? 'motor2' : 'motor1';
    deps.onSettingsChange({ ...cur, eggAxis });
    syncAxisLabels();
    updateJogReadouts();
  });

  // ── 2. Motor Cards (Motor 1 & Motor 2) ──────────────────────────────────
  function createMotorCard(axis: 'motor1' | 'motor2', title: string, subtitle: string): {
    card: HTMLElement;
    setRoleLabel: (roleTitle: string, roleSubtitle: string) => void;
    syncFromSettings: (m: MotorSettings) => void;
  } {
    const card = document.createElement('section');
    card.className = 'card';
    card.innerHTML = `
      <div class="card-header">
        <div>
          <h2 class="card-title" data-role="motor-title">${title}</h2>
          <p class="card-subtitle" data-role="motor-subtitle">${subtitle}</p>
        </div>
        <span class="pill-badge" data-role="rev-badge">3200 / rev</span>
      </div>
      <div class="grid-2">
        <label class="field">
          <span class="field-label">Steps / Revolution</span>
          <input class="input mono" type="number" min="1" max="10000" step="1" data-role="steps-rev" />
        </label>
        <label class="field">
          <span class="field-label">Microstepping</span>
          <select class="select" data-role="microstep">
            ${MICROSTEPPING_OPTIONS.map((m) => `<option value="${m}">1/${m}</option>`).join('')}
          </select>
        </label>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" data-role="invert" />
        <span>Invert motor direction</span>
      </label>
      <details class="pin-details">
        <summary>GPIO Pinout Reference (default / future firmware)</summary>
        <div class="grid-3">
          <label class="field">
            <span class="field-label">STEP</span>
            <input class="input mono" type="text" data-role="pin-step" />
          </label>
          <label class="field">
            <span class="field-label">DIR</span>
            <input class="input mono" type="text" data-role="pin-dir" />
          </label>
          <label class="field">
            <span class="field-label">ENABLE</span>
            <input class="input mono" type="text" data-role="pin-en" />
          </label>
        </div>
      </details>
    `;

    const titleEl = card.querySelector<HTMLElement>('[data-role="motor-title"]')!;
    const subtitleEl = card.querySelector<HTMLElement>('[data-role="motor-subtitle"]')!;
    const revBadge = card.querySelector<HTMLElement>('[data-role="rev-badge"]')!;
    const stepsRevEl = card.querySelector<HTMLInputElement>('[data-role="steps-rev"]')!;
    const microstepEl = card.querySelector<HTMLSelectElement>('[data-role="microstep"]')!;
    const invertEl = card.querySelector<HTMLInputElement>('[data-role="invert"]')!;
    const pinStepEl = card.querySelector<HTMLInputElement>('[data-role="pin-step"]')!;
    const pinDirEl = card.querySelector<HTMLInputElement>('[data-role="pin-dir"]')!;
    const pinEnEl = card.querySelector<HTMLInputElement>('[data-role="pin-en"]')!;

    const emitUpdate = () => {
      const cur = deps.getSettings();
      const updatedMotor: MotorSettings = {
        stepsPerRev: Math.max(1, Number(stepsRevEl.value) || 200),
        microstepping: (Number(microstepEl.value) || 16) as Microstepping,
        invertDirection: invertEl.checked,
        pins: {
          step: pinStepEl.value.trim() || cur[axis].pins.step,
          dir: pinDirEl.value.trim() || cur[axis].pins.dir,
          enable: pinEnEl.value.trim() || cur[axis].pins.enable,
        },
      };
      revBadge.textContent = `${microstepsPerRev(updatedMotor)} / rev`;
      deps.onSettingsChange({ ...cur, [axis]: updatedMotor });
      updateJogReadouts();
    };

    [stepsRevEl, microstepEl, invertEl, pinStepEl, pinDirEl, pinEnEl].forEach((el) =>
      el.addEventListener('change', emitUpdate),
    );

    const syncFromSettings = (m: MotorSettings) => {
      stepsRevEl.value = String(m.stepsPerRev);
      microstepEl.value = String(m.microstepping);
      invertEl.checked = m.invertDirection;
      pinStepEl.value = m.pins.step;
      pinDirEl.value = m.pins.dir;
      pinEnEl.value = m.pins.enable;
      revBadge.textContent = `${microstepsPerRev(m)} / rev`;
    };

    const setRoleLabel = (roleTitle: string, roleSubtitle: string) => {
      titleEl.textContent = roleTitle;
      subtitleEl.textContent = roleSubtitle;
    };

    return { card, setRoleLabel, syncFromSettings };
  }

  const m1Card = createMotorCard('motor1', 'Motor 1 · Egg Rotation', 'Rotary chuck / spindle axis');
  const m2Card = createMotorCard('motor2', 'Motor 2 · Pen Arm', 'Latitude sweep axis');

  // ── 3. Pen Servo & Trim Card ─────────────────────────────────────────────
  const servoCard = document.createElement('section');
  servoCard.className = 'card';
  servoCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Pen Servo &amp; Trim</h2>
        <p class="card-subtitle">Calibrate pen-up and pen-down contact positions</p>
      </div>
      <span class="pill-badge" data-role="servo-pin-badge">D12</span>
    </div>
    <div class="grid-2">
      <label class="field">
        <span class="field-label">Pen Up Position</span>
        <input class="input mono" type="number" min="1000" max="40000" step="100" data-role="servo-up" />
      </label>
      <label class="field">
        <span class="field-label">Pen Down Position</span>
        <input class="input mono" type="number" min="1000" max="40000" step="100" data-role="servo-down" />
      </label>
      <label class="field">
        <span class="field-label">Raise Delay (ms)</span>
        <input class="input mono" type="number" min="0" max="2000" step="10" data-role="delay-up" />
      </label>
      <label class="field">
        <span class="field-label">Lower Delay (ms)</span>
        <input class="input mono" type="number" min="0" max="2000" step="10" data-role="delay-down" />
      </label>
    </div>
    <label class="checkbox-row">
      <input type="checkbox" data-role="servo-invert" />
      <span>Invert servo direction</span>
    </label>
    <details class="pin-details">
      <summary>Servo GPIO Pin Reference</summary>
      <label class="field">
        <span class="field-label">SERVO PWM PIN</span>
        <input class="input mono" type="text" data-role="servo-pin" />
      </label>
    </details>
    <div style="display:flex;gap:10px;flex-wrap:wrap;">
      <button type="button" class="btn" data-role="test-up">Test Pen Up</button>
      <button type="button" class="btn" data-role="test-down">Test Pen Down</button>
    </div>
  `;

  const servoPinBadge = servoCard.querySelector<HTMLElement>('[data-role="servo-pin-badge"]')!;
  const servoUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-up"]')!;
  const servoDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-down"]')!;
  const delayUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="delay-up"]')!;
  const delayDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="delay-down"]')!;
  const servoInvertEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-invert"]')!;
  const servoPinEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-pin"]')!;
  const testUpBtn = servoCard.querySelector<HTMLButtonElement>('[data-role="test-up"]')!;
  const testDownBtn = servoCard.querySelector<HTMLButtonElement>('[data-role="test-down"]')!;

  const emitServoUpdate = () => {
    const cur = deps.getSettings();
    const nextServo = {
      upPosition: Number(servoUpEl.value) || 18000,
      downPosition: Number(servoDownEl.value) || 14000,
      raiseDelayMs: Math.max(0, Number(delayUpEl.value) || 0),
      lowerDelayMs: Math.max(0, Number(delayDownEl.value) || 0),
      invertDirection: servoInvertEl.checked,
      pin: servoPinEl.value.trim() || cur.servo.pin,
    };
    servoPinBadge.textContent = nextServo.pin;
    deps.onSettingsChange({ ...cur, servo: nextServo });
  };

  [servoUpEl, servoDownEl, delayUpEl, delayDownEl, servoInvertEl, servoPinEl].forEach((el) =>
    el.addEventListener('change', emitServoUpdate),
  );

  async function sendPenState(down: boolean): Promise<void> {
    const session = deps.getSession();
    const s = deps.getSettings().servo;
    penIsDown = down;
    updateJogReadouts();
    if (!session) {
      setNotice('Connect a device to test pen servo on hardware.');
      return;
    }
    const pos = effectiveServoPositions(s);
    await session.client.configurePen(pos.up, pos.down);
    const inverted = PROFILES[session.result.profileId].pen.polarity === 'inverted';
    const ebbState = down ? (inverted ? 1 : 0) : (inverted ? 0 : 1);
    const delay = down ? s.lowerDelayMs : s.raiseDelayMs;
    await session.client.send(`SP,${ebbState},${delay}`);
    setNotice(down ? 'Pen lowered.' : 'Pen raised.');
  }

  testUpBtn.addEventListener('click', () => void sendPenState(false));
  testDownBtn.addEventListener('click', () => void sendPenState(true));

  // ── 4. Machine Geometry (Chassis & Arm) Card ─────────────────────────────
  const geoCard = document.createElement('section');
  geoCard.className = 'card';
  geoCard.style.gridColumn = '1 / -1';
  geoCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Machine Geometry &amp; Arm Kinematics</h2>
        <p class="card-subtitle">Physical arm &amp; cup dimensions for inverse kinematics and collision bounds</p>
      </div>
      <span class="pill-badge" data-role="geo-badge">herbert-b1</span>
    </div>
    <div class="grid-3">
      <label class="field">
        <span class="field-label">Chassis Preset</span>
        <select class="select" data-role="geo-preset">
          <option value="herbert-b1">herbert_b1 (3D Printed EggDuino)</option>
          <option value="original-eggbot">Original EggBot</option>
          <option value="custom">Custom</option>
        </select>
      </label>
      <label class="field">
        <span class="field-label">Arm Length (mm)</span>
        <input class="input mono" type="number" min="30" max="200" step="0.5" data-role="geo-arm" />
      </label>
      <label class="field">
        <span class="field-label">Pivot Height (mm)</span>
        <input class="input mono" type="number" min="30" max="200" step="1" data-role="geo-pivot" />
      </label>
      <label class="field">
        <span class="field-label">Chuck Cup Ø (mm)</span>
        <input class="input mono" type="number" min="8" max="60" step="1" data-role="geo-chuck" />
      </label>
      <label class="field">
        <span class="field-label">Tailstock Cup Ø (mm)</span>
        <input class="input mono" type="number" min="8" max="60" step="1" data-role="geo-tail" />
      </label>
    </div>
  `;

  const geoBadge = geoCard.querySelector<HTMLElement>('[data-role="geo-badge"]')!;
  const geoPresetEl = geoCard.querySelector<HTMLSelectElement>('[data-role="geo-preset"]')!;
  const geoArmEl = geoCard.querySelector<HTMLInputElement>('[data-role="geo-arm"]')!;
  const geoPivotEl = geoCard.querySelector<HTMLInputElement>('[data-role="geo-pivot"]')!;
  const geoChuckEl = geoCard.querySelector<HTMLInputElement>('[data-role="geo-chuck"]')!;
  const geoTailEl = geoCard.querySelector<HTMLInputElement>('[data-role="geo-tail"]')!;

  geoPresetEl.addEventListener('change', () => {
    const preset = geoPresetEl.value as ChassisPresetId;
    const cur = deps.getSettings();
    const nextGeo = createMachineGeometryPreset(preset);
    deps.onSettingsChange({ ...cur, geometry: nextGeo });
    syncAll();
  });

  [geoArmEl, geoPivotEl, geoChuckEl, geoTailEl].forEach((el) =>
    el.addEventListener('change', () => {
      const cur = deps.getSettings();
      const nextGeo = {
        preset: 'custom' as const,
        armLengthMm: Math.max(30, Number(geoArmEl.value) || 72.5),
        pivotHeightMm: Math.max(30, Number(geoPivotEl.value) || 62),
        chuckDiameterMm: Math.max(8, Number(geoChuckEl.value) || 24),
        tailstockDiameterMm: Math.max(8, Number(geoTailEl.value) || 20),
      };
      deps.onSettingsChange({ ...cur, geometry: nextGeo });
      geoPresetEl.value = 'custom';
      geoBadge.textContent = 'custom';
    }),
  );

  // ── 5. Manual Control / Jogging Card ─────────────────────────────────────
  const jogCard = document.createElement('section');
  jogCard.className = 'card';
  jogCard.style.gridColumn = '1 / -1';
  jogCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Manual Control &amp; Jogging</h2>
        <p class="card-subtitle">Move motors and test pen directly for alignment</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <label class="field" style="flex-direction:row;align-items:center;gap:8px;">
          <span class="field-label">Step</span>
          <select class="select" data-role="jog-inc" style="width:auto;">
            ${JOG_INCREMENTS.map((inc, i) => `<option value="${i}">${inc.label}</option>`).join('')}
          </select>
        </label>
        <button type="button" class="btn btn-sm" data-role="toggle-motors">Enable Motors</button>
        <button type="button" class="btn btn-sm" data-role="set-home">Set Home (0,0)</button>
      </div>
    </div>
    <div class="grid-2">
      <div class="jog-pad">
        <button type="button" class="btn" data-role="egg-neg">◀ Egg -</button>
        <div class="jog-readout" data-role="egg-readout"><strong>0 steps</strong>0.0°</div>
        <button type="button" class="btn" data-role="egg-pos">Egg + ▶</button>
      </div>
      <div class="jog-pad">
        <button type="button" class="btn" data-role="arm-neg">▼ Arm -</button>
        <div class="jog-readout" data-role="arm-readout"><strong>0 steps</strong>0.0°</div>
        <button type="button" class="btn" data-role="arm-pos">Arm + ▲</button>
      </div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
      <div style="display:flex;gap:10px;">
        <button type="button" class="btn" data-role="jog-pen-toggle">Pen: Up</button>
      </div>
      <span class="card-subtitle" data-role="jog-notice"></span>
    </div>
  `;

  const jogIncEl = jogCard.querySelector<HTMLSelectElement>('[data-role="jog-inc"]')!;
  jogIncEl.value = String(selectedIncrementIdx);
  jogIncEl.addEventListener('change', () => {
    selectedIncrementIdx = Number(jogIncEl.value) || 0;
  });

  const toggleMotorsBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="toggle-motors"]')!;
  const setHomeBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="set-home"]')!;
  const eggNegBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="egg-neg"]')!;
  const eggPosBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="egg-pos"]')!;
  const armNegBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="arm-neg"]')!;
  const armPosBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="arm-pos"]')!;
  const eggReadout = jogCard.querySelector<HTMLElement>('[data-role="egg-readout"]')!;
  const armReadout = jogCard.querySelector<HTMLElement>('[data-role="arm-readout"]')!;
  const jogPenToggleBtn = jogCard.querySelector<HTMLButtonElement>('[data-role="jog-pen-toggle"]')!;
  const jogNoticeEl = jogCard.querySelector<HTMLElement>('[data-role="jog-notice"]')!;

  function setNotice(msg: string): void {
    statusNotice = msg;
    jogNoticeEl.textContent = statusNotice;
  }

  function syncAxisLabels(): void {
    const s = deps.getSettings();
    const swapped = s.eggAxis === 'motor2';
    m1Card.setRoleLabel(
      swapped ? 'Motor 1 · Pen Arm' : 'Motor 1 · Egg Rotation',
      swapped ? 'Latitude sweep axis' : 'Rotary chuck / spindle axis',
    );
    m2Card.setRoleLabel(
      swapped ? 'Motor 2 · Egg Rotation' : 'Motor 2 · Pen Arm',
      swapped ? 'Rotary chuck / spindle axis' : 'Latitude sweep axis',
    );
    eggNegBtn.textContent = swapped ? '◀ Egg (M2) -' : '◀ Egg (M1) -';
    eggPosBtn.textContent = swapped ? 'Egg (M2) + ▶' : 'Egg (M1) + ▶';
    armNegBtn.textContent = swapped ? '▼ Arm (M1) -' : '▼ Arm (M2) -';
    armPosBtn.textContent = swapped ? 'Arm (M1) + ▲' : 'Arm (M2) + ▲';
  }

  function updateJogReadouts(): void {
    const mapping = resolveAxisMapping(deps.getSettings());
    const eggDeg = stepsToDegrees(eggSteps, mapping.eggMotor).toFixed(1);
    const armDeg = stepsToDegrees(armSteps, mapping.armMotor).toFixed(1);
    eggReadout.innerHTML = `<strong>${eggSteps} steps</strong>${eggDeg}°`;
    armReadout.innerHTML = `<strong>${armSteps} steps</strong>${armDeg}°`;
    toggleMotorsBtn.textContent = motorsEnabled ? 'Disable Motors' : 'Enable Motors';
    jogPenToggleBtn.textContent = penIsDown ? 'Pen: Down (Raise)' : 'Pen: Up (Lower)';
  }

  async function jogAxis(logicalAxis: 'egg' | 'arm', dir: -1 | 1): Promise<void> {
    const inc = JOG_INCREMENTS[selectedIncrementIdx] ?? JOG_INCREMENTS[0];
    const session = deps.getSession();
    const s = deps.getSettings();
    const effectiveSettings =
      session?.result.profileId === 'eieiai'
        ? {
            ...s,
            motor1: { ...s.motor1, invertDirection: false },
            motor2: { ...s.motor2, invertDirection: false },
          }
        : s;
    const mapping = resolveAxisMapping(effectiveSettings);
    const motor = logicalAxis === 'egg' ? mapping.eggMotor : mapping.armMotor;
    const delta =
      inc.kind === 'steps'
        ? inc.value * dir * (motor.invertDirection ? -1 : 1)
        : degreesToSteps(inc.value * dir, motor);

    if (logicalAxis === 'egg') eggSteps += delta;
    else armSteps += delta;
    updateJogReadouts();

    if (!session) {
      setNotice('Previewing jog locally (connect hardware to move real motors).');
      return;
    }
    const durationMs = Math.max(20, Math.min(2000, Math.abs(delta) * 2));
    const wire =
      logicalAxis === 'egg'
        ? mapping.toWireSteps(delta, 0)
        : mapping.toWireSteps(0, delta);
    await session.client.send(`SM,${durationMs},${wire.m1},${wire.m2}`);
    const hwLabel = logicalAxis === 'egg' ? mapping.eggAxis.toUpperCase() : mapping.armAxis.toUpperCase();
    setNotice(`Jogged ${logicalAxis} (${hwLabel}) by ${delta} steps.`);
  }

  eggNegBtn.addEventListener('click', () => void jogAxis('egg', -1));
  eggPosBtn.addEventListener('click', () => void jogAxis('egg', 1));
  armNegBtn.addEventListener('click', () => void jogAxis('arm', -1));
  armPosBtn.addEventListener('click', () => void jogAxis('arm', 1));

  toggleMotorsBtn.addEventListener('click', async () => {
    const nextEnabled = !motorsEnabled;
    const session = deps.getSession();
    if (!session) {
      motorsEnabled = nextEnabled;
      updateJogReadouts();
      setNotice('Connect hardware to enable/disable stepper drivers.');
      return;
    }
    const mode = nextEnabled ? 1 : 0;
    try {
      await session.client.send(`EM,${mode},${mode}`);
      motorsEnabled = nextEnabled;
      updateJogReadouts();
      setNotice(motorsEnabled ? 'Motors enabled.' : 'Motors disabled (free to turn by hand).');
    } catch (err) {
      setNotice(`Failed to ${nextEnabled ? 'enable' : 'disable'} motors: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  setHomeBtn.addEventListener('click', async () => {
    eggSteps = 0;
    armSteps = 0;
    updateJogReadouts();
    const session = deps.getSession();
    if (session && PROFILES[session.result.profileId].features.qs) {
      try {
        await session.client.send('CS');
      } catch {
        // Ignore CS failures.
      }
    }
    setNotice('Home position zeroed at current location.');
  });

  jogPenToggleBtn.addEventListener('click', () => void sendPenState(!penIsDown));

  // ── Assemble & Sync ──────────────────────────────────────────────────────
  root.append(connCard, servoCard, m1Card.card, m2Card.card, geoCard, jogCard);

  function syncAll(): void {
    const s = deps.getSettings();
    axisWiringEl.value = s.eggAxis;
    syncAxisLabels();
    m1Card.syncFromSettings(s.motor1);
    m2Card.syncFromSettings(s.motor2);
    geoPresetEl.value = s.geometry.preset;
    geoBadge.textContent = s.geometry.preset;
    geoArmEl.value = String(s.geometry.armLengthMm);
    geoPivotEl.value = String(s.geometry.pivotHeightMm);
    geoChuckEl.value = String(s.geometry.chuckDiameterMm);
    geoTailEl.value = String(s.geometry.tailstockDiameterMm);
    servoUpEl.value = String(s.servo.upPosition);
    servoDownEl.value = String(s.servo.downPosition);
    delayUpEl.value = String(s.servo.raiseDelayMs);
    delayDownEl.value = String(s.servo.lowerDelayMs);
    servoInvertEl.checked = s.servo.invertDirection;
    servoPinEl.value = s.servo.pin;
    servoPinBadge.textContent = s.servo.pin;
    updateJogReadouts();
  }

  function refreshConnectionState(): void {
    const session = deps.getSession();
    if (session) {
      const profile = PROFILES[session.result.profileId];
      connBadge.textContent = 'Connected';
      connDetails.textContent = `${profile.label} · ${session.result.identityLine ?? 'Detected'} (${session.result.baud} baud)`;
    } else {
      connBadge.textContent = 'Disconnected';
      connDetails.textContent = 'No device connected. Use Connect in the top bar.';
    }
  }

  function syncFromDeviceStatus(status: DeviceLiveStatus): void {
    motorsEnabled = status.motorsEnabled;
    penIsDown = status.penDown;
    const s = deps.getSettings();
    if (s.eggAxis === 'motor2') {
      eggSteps = status.armSteps;
      armSteps = status.eggSteps;
    } else {
      eggSteps = status.eggSteps;
      armSteps = status.armSteps;
    }
    updateJogReadouts();
  }

  syncAll();
  refreshConnectionState();

  return {
    element: root,
    refreshConnectionState,
    syncSettingsUI: syncAll,
    syncFromDeviceStatus,
  };
}
