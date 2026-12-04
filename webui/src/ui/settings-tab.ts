import type { EbbClient } from '../ebb/client.js';
import type { GrblClient } from '../gcode/grbl-client.js';
import type { DetectionResult } from '../profiles/detect.js';
import type { DeviceWifiConfig, DeviceWifiPatch } from '../profiles/json-channel.js';
import {
  MACHINE_PROFILE_PRESETS,
  MICROSTEPPING_OPTIONS,
  createDefaultGcodeSettings,
  createMachineGeometryPreset,
  createMotionSettingsPreset,
  degreesToSteps,
  effectiveServoPositions,
  inferMotionPreset,
  isEieiaiMachineProfile,
  isGcodeMachineProfile,
  microstepsPerRev,
  resolveAxisMapping,
  stepsToDegrees,
  type AxisId,
  type ChassisPresetId,
  type GcodePenMode,
  type MachineSettings,
  type Microstepping,
  type MotionPresetId,
  type MotorSettings,
} from '../profiles/machine-settings.js';
import { PROFILES } from '../profiles/profiles.js';

export interface SettingsTabDeps {
  getSettings: () => MachineSettings;
  onSettingsChange: (next: MachineSettings) => void;
  getSession: () => {
    result: DetectionResult;
    client: EbbClient;
    grblClient?: GrblClient;
    connectionKind?: 'usb' | 'wifi';
    wifiHost?: string;
  } | null;
  getWifiInfo?: () => {
    supported: boolean;
    config: DeviceWifiConfig | null;
    hasAccessPassword?: boolean;
  };
  onSaveWifi?: (patch: DeviceWifiPatch, accessPassword?: string) => Promise<void>;
  getConfigStatus?: () => string | null;
  onConnectClick?: () => void;
  onDisconnectClick?: () => void;
}

export interface DeviceLiveStatus {
  state?: string;
  motorsEnabled: boolean;
  penDown: boolean;
  eggSteps: number;
  armSteps: number;
  wifiMode?: 'off' | 'ap' | 'sta_connecting' | 'sta';
  ip?: string;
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
        <p class="card-subtitle" data-role="machine-profile-hint">Auto-detect EggDuino, Ei-Ei-Ai, EBB, or Grbl/FluidNC over USB</p>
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
    <div data-role="grbl-sync-row" style="display:none;margin-top:8px;">
      <button type="button" class="btn btn-sm" data-role="grbl-sync-btn">Sync Motor Settings ($100/$101/$3) to Grbl/FluidNC</button>
    </div>
  `;

  const connBadge = connCard.querySelector<HTMLElement>('[data-role="conn-badge"]')!;
  const connDetails = connCard.querySelector<HTMLElement>('[data-role="conn-details"]')!;
  const machineProfileHintEl = connCard.querySelector<HTMLElement>('[data-role="machine-profile-hint"]')!;
  const axisWiringEl = connCard.querySelector<HTMLSelectElement>('[data-role="axis-wiring"]')!;
  const grblSyncRow = connCard.querySelector<HTMLElement>('[data-role="grbl-sync-row"]')!;
  const grblSyncBtn = connCard.querySelector<HTMLButtonElement>('[data-role="grbl-sync-btn"]')!;

  grblSyncBtn.addEventListener('click', async () => {
    const session = deps.getSession();
    if (!session?.grblClient) return;
    const s = deps.getSettings();
    const mapping = resolveAxisMapping(s);
    try {
      await session.grblClient.syncMotorSettings({
        eggStepsPerRev: microstepsPerRev(mapping.eggMotor),
        armStepsPerRev: microstepsPerRev(mapping.armMotor),
        invertEgg: mapping.eggMotor.invertDirection,
        invertArm: mapping.armMotor.invertDirection,
      });
      setNotice('Synced $100/$101 (steps/deg) and $3 (dir invert) to Grbl/FluidNC.');
    } catch (err) {
      setNotice(`Grbl sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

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
    <div class="grid-2" data-role="ebb-servo-grid">
      <label class="field">
        <span class="field-label">Pen Up Position</span>
        <input class="input mono" type="number" min="1000" max="40000" step="100" data-role="servo-up" />
      </label>
      <label class="field">
        <span class="field-label">Pen Down Position</span>
        <input class="input mono" type="number" min="1000" max="40000" step="100" data-role="servo-down" />
      </label>
      <label class="field" title="Pause after pen-up command before moving (does not change servo speed)">
        <span class="field-label">Pen-Up Wait / Delay (ms)</span>
        <input class="input mono" type="number" min="0" max="2000" step="10" data-role="delay-up" />
      </label>
      <label class="field" title="Pause after pen-down command so pen settles before moving (does not change servo speed)">
        <span class="field-label">Pen-Down Wait / Delay (ms)</span>
        <input class="input mono" type="number" min="0" max="2000" step="10" data-role="delay-down" />
      </label>
      <label class="field" data-role="eieiai-rate-up-field" title="0 = max speed; 1–500 = smooth lift speed (requires eieiai firmware)">
        <span class="field-label">Servo Lift Speed (0=max, eieiai)</span>
        <input class="input mono" type="number" min="0" max="1000" step="25" data-role="servo-rate-up" />
      </label>
      <label class="field" data-role="eieiai-rate-down-field" title="0 = max speed; 1–500 = smooth drop speed onto egg (requires eieiai firmware)">
        <span class="field-label">Servo Drop Speed (0=max, eieiai)</span>
        <input class="input mono" type="number" min="0" max="1000" step="25" data-role="servo-rate-down" />
      </label>
    </div>
    <div class="grid-2" data-role="gcode-servo-grid" style="display:none;">
      <label class="field" style="grid-column:1/-1;">
        <span class="field-label">G-Code Pen Command Mode</span>
        <select class="select" data-role="gcode-pen-mode">
          <option value="servo-s">RC Servo (M3 S&lt;up/down&gt;) — FluidNC / grblHAL</option>
          <option value="z-axis">Z-Axis Stepper (G0/G1 Z&lt;up/down&gt;)</option>
          <option value="spindle-on-off">Spindle / Solenoid (M3 S&lt;down&gt; / M5)</option>
          <option value="custom">Custom G-Code / M-Code</option>
        </select>
      </label>
      <label class="field" data-role="gcode-num-up-field">
        <span class="field-label">G-Code Pen Up (S / Z)</span>
        <input class="input mono" type="number" step="1" data-role="gcode-pen-up" />
      </label>
      <label class="field" data-role="gcode-num-down-field">
        <span class="field-label">G-Code Pen Down (S / Z)</span>
        <input class="input mono" type="number" step="1" data-role="gcode-pen-down" />
      </label>
      <label class="field" data-role="gcode-custom-up-field" style="display:none;">
        <span class="field-label">Custom Pen Up Command</span>
        <input class="input mono" type="text" placeholder="e.g. M280 P0 S90" data-role="gcode-custom-up" />
      </label>
      <label class="field" data-role="gcode-custom-down-field" style="display:none;">
        <span class="field-label">Custom Pen Down Command</span>
        <input class="input mono" type="text" placeholder="e.g. M280 P0 S40" data-role="gcode-custom-down" />
      </label>
      <label class="field" style="grid-column:1/-1;">
        <span class="field-label">Base Draw Feed Rate (deg/min)</span>
        <input class="input mono" type="number" min="60" max="12000" step="100" data-role="gcode-feed" />
      </label>
    </div>
    <p class="card-subtitle" data-role="servo-hint" style="margin-top:6px;">Wait/Delay pauses motion after the command; Servo Speed controls smooth ramping on eieiai firmware.</p>
    <label class="checkbox-row" data-role="ebb-servo-invert-row">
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

  const ebbServoGrid = servoCard.querySelector<HTMLElement>('[data-role="ebb-servo-grid"]')!;
  const gcodeServoGrid = servoCard.querySelector<HTMLElement>('[data-role="gcode-servo-grid"]')!;
  const eieiaiRateUpField = servoCard.querySelector<HTMLElement>('[data-role="eieiai-rate-up-field"]')!;
  const eieiaiRateDownField = servoCard.querySelector<HTMLElement>('[data-role="eieiai-rate-down-field"]')!;
  const ebbServoInvertRow = servoCard.querySelector<HTMLElement>('[data-role="ebb-servo-invert-row"]')!;
  const servoHintEl = servoCard.querySelector<HTMLElement>('[data-role="servo-hint"]')!;
  const gcodePenModeEl = servoCard.querySelector<HTMLSelectElement>('[data-role="gcode-pen-mode"]')!;
  const gcodeNumUpField = servoCard.querySelector<HTMLElement>('[data-role="gcode-num-up-field"]')!;
  const gcodeNumDownField = servoCard.querySelector<HTMLElement>('[data-role="gcode-num-down-field"]')!;
  const gcodeCustomUpField = servoCard.querySelector<HTMLElement>('[data-role="gcode-custom-up-field"]')!;
  const gcodeCustomDownField = servoCard.querySelector<HTMLElement>('[data-role="gcode-custom-down-field"]')!;
  const gcodePenUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="gcode-pen-up"]')!;
  const gcodePenDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="gcode-pen-down"]')!;
  const gcodeCustomUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="gcode-custom-up"]')!;
  const gcodeCustomDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="gcode-custom-down"]')!;
  const gcodeFeedEl = servoCard.querySelector<HTMLInputElement>('[data-role="gcode-feed"]')!;
  const servoPinBadge = servoCard.querySelector<HTMLElement>('[data-role="servo-pin-badge"]')!;
  const servoUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-up"]')!;
  const servoDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-down"]')!;
  const delayUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="delay-up"]')!;
  const delayDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="delay-down"]')!;
  const rateUpEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-rate-up"]')!;
  const rateDownEl = servoCard.querySelector<HTMLInputElement>('[data-role="servo-rate-down"]')!;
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
      raiseRate: Math.max(0, Number(rateUpEl.value) || 0),
      lowerRate: Math.max(0, Number(rateDownEl.value) || 0),
      invertDirection: servoInvertEl.checked,
      pin: servoPinEl.value.trim() || cur.servo.pin,
    };
    servoPinBadge.textContent = nextServo.pin;
    deps.onSettingsChange({ ...cur, servo: nextServo });
  };

  [servoUpEl, servoDownEl, delayUpEl, delayDownEl, rateUpEl, rateDownEl, servoInvertEl, servoPinEl].forEach((el) =>
    el.addEventListener('change', emitServoUpdate),
  );

  const emitGcodeUpdate = () => {
    const cur = deps.getSettings();
    const nextGcode = {
      penMode: gcodePenModeEl.value as GcodePenMode,
      penUpValue: Number(gcodePenUpEl.value) || 0,
      penDownValue: Number(gcodePenDownEl.value) || 0,
      customPenUpCmd: gcodeCustomUpEl.value,
      customPenDownCmd: gcodeCustomDownEl.value,
      feedRateDegPerMin: Math.max(60, Number(gcodeFeedEl.value) || 1800),
    };
    const nextSettings = { ...cur, gcode: nextGcode };
    deps.onSettingsChange(nextSettings);
    applyProgressiveDisclosure(nextSettings);
  };
  [gcodePenModeEl, gcodePenUpEl, gcodePenDownEl, gcodeCustomUpEl, gcodeCustomDownEl, gcodeFeedEl].forEach((el) =>
    el.addEventListener('change', emitGcodeUpdate),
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
    if (session.grblClient) {
      const gc = deps.getSettings().gcode ?? createDefaultGcodeSettings();
      const val = down ? gc.penDownValue : gc.penUpValue;
      const line =
        gc.penMode === 'custom'
          ? (down ? gc.customPenDownCmd : gc.customPenUpCmd)?.trim() || (down ? 'M3 S255' : 'M5')
          : gc.penMode === 'z-axis'
            ? down
              ? `G1 Z${val} F${gc.feedRateDegPerMin}`
              : `G0 Z${val}`
            : gc.penMode === 'spindle-on-off'
              ? down
                ? `M3 S${val}`
                : 'M5'
              : `M3 S${val}`;
      await session.grblClient.send(line);
      setNotice(down ? `Pen lowered (${line}).` : `Pen raised (${line}).`);
      return;
    }
    const hasRates = (s.raiseRate ?? 0) > 0 || (s.lowerRate ?? 0) > 0 || session.result.profileId === 'eieiai';
    if (hasRates) {
      await session.client.configurePen(pos.up, pos.down, s.raiseRate ?? 0, s.lowerRate ?? 0);
    } else {
      await session.client.configurePen(pos.up, pos.down);
    }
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
    if (session.grblClient) {
      const deg = stepsToDegrees(delta, logicalAxis === 'egg' ? mapping.eggMotor : mapping.armMotor);
      const axisLetter = logicalAxis === 'egg' ? 'X' : 'Y';
      await session.grblClient.send('G91');
      await session.grblClient.send(`G0 ${axisLetter}${deg.toFixed(3)}`);
      await session.grblClient.send('G90');
      setNotice(`Jogged ${logicalAxis} (${axisLetter}) by ${deg.toFixed(1)}°.`);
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
  const wifiCard = document.createElement('section');
  wifiCard.className = 'card';
  wifiCard.dataset.role = 'wifi-card';
  wifiCard.style.display = 'none';
  wifiCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Wi-Fi &amp; Hostname</h2>
        <p class="card-subtitle">AP runs for 60s at boot (192.168.4.1), then joins Home Wi-Fi if configured</p>
      </div>
      <span class="pill-badge" data-role="wifi-live-ip">Wi-Fi</span>
    </div>
    <label class="checkbox-row" style="margin-bottom:10px;">
      <input type="checkbox" data-role="wifi-enabled" checked />
      <span>Enable Wi-Fi radio</span>
    </label>
    <div style="margin-top:8px;padding-top:10px;border-top:1px solid var(--border-subtle);">
      <div class="field-label" style="margin-bottom:6px;color:var(--text-primary);">Device &amp; Home Wi-Fi (Station)</div>
      <div class="grid-2">
        <label class="field" style="grid-column:1/-1;">
          <span class="field-label">Hostname (mDNS: &lt;host&gt;.local)</span>
          <input class="input mono" type="text" maxlength="32" data-role="wifi-hostname" />
        </label>
        <label class="field">
          <span class="field-label">Home Wi-Fi SSID</span>
          <input class="input mono" type="text" maxlength="32" data-role="wifi-ssid" placeholder="Leave blank for AP-only" />
        </label>
        <label class="field">
          <span class="field-label">Home Wi-Fi Password</span>
          <input class="input mono" type="password" maxlength="64" data-role="wifi-pass" placeholder="Enter Wi-Fi password" />
        </label>
      </div>
    </div>
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-subtle);">
      <div class="field-label" style="margin-bottom:6px;color:var(--text-primary);">Setup Access Point (after reboot)</div>
      <div class="grid-2">
        <label class="field">
          <span class="field-label">AP SSID</span>
          <input class="input mono" type="text" maxlength="32" data-role="wifi-ap-ssid" />
        </label>
        <label class="field">
          <span class="field-label">AP Password</span>
          <input class="input mono" type="password" maxlength="63" data-role="wifi-ap-pass" placeholder="Blank = open AP (or 8+ chars)" />
        </label>
      </div>
    </div>
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-subtle);">
      <div class="field-label" style="margin-bottom:6px;color:var(--text-primary);">Controller Access Protection (optional)</div>
      <div style="display:flex;gap:8px;align-items:end;">
        <label class="field" style="flex:1;">
          <span class="field-label">Device Access Password</span>
          <input class="input mono" type="password" maxlength="32" data-role="wifi-access-pass" placeholder="Blank = open access on LAN" />
        </label>
        <button type="button" class="btn btn-sm" data-role="wifi-access-clear" style="display:none;margin-bottom:2px;">Clear</button>
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:10px;margin-top:14px;">
      <button type="button" class="btn btn-primary" data-role="wifi-save-btn">Save Wi-Fi &amp; Hostname</button>
      <span class="muted" data-role="wifi-status" style="font-size:0.82rem;"></span>
    </div>
  `;

  const wifiEnabledEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-enabled"]')!;
  const wifiLiveIpEl = wifiCard.querySelector<HTMLElement>('[data-role="wifi-live-ip"]')!;
  const wifiHostnameEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-hostname"]')!;
  const wifiApSsidEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-ap-ssid"]')!;
  const wifiApPassEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-ap-pass"]')!;
  const wifiSsidEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-ssid"]')!;
  const wifiPassEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-pass"]')!;
  const wifiAccessPassEl = wifiCard.querySelector<HTMLInputElement>('[data-role="wifi-access-pass"]')!;
  const wifiAccessClearBtn = wifiCard.querySelector<HTMLButtonElement>('[data-role="wifi-access-clear"]')!;
  const wifiSaveBtn = wifiCard.querySelector<HTMLButtonElement>('[data-role="wifi-save-btn"]')!;
  const wifiStatusEl = wifiCard.querySelector<HTMLElement>('[data-role="wifi-status"]')!;

  function syncWifiVisibility(): void {
    const info = deps.getWifiInfo?.();
    wifiCard.style.display = info?.supported ? '' : 'none';
  }

  function syncWifiCard(): void {
    syncWifiVisibility();
    const info = deps.getWifiInfo?.();
    if (!info || !info.supported) return;
    const wc = info.config;
    wifiEnabledEl.checked = wc?.enabled ?? true;
    wifiHostnameEl.value = wc?.hostname ?? 'eieiai';
    wifiApSsidEl.value = wc?.apSsid ?? 'eieiai';
    wifiSsidEl.value = wc?.ssid ?? '';
    wifiApPassEl.value = '';
    wifiPassEl.value = '';
    wifiApPassEl.placeholder = wc?.apHasPassword
      ? '•••••••• (unchanged unless entered)'
      : 'Blank = open AP (or 8+ chars)';
    wifiPassEl.placeholder = wc?.hasPassword
      ? '•••••••• (unchanged unless entered)'
      : 'Enter Wi-Fi password';
    wifiAccessPassEl.value = '';
    wifiAccessPassEl.placeholder = info.hasAccessPassword
      ? '•••••••• (protected — enter new to change)'
      : 'Blank = open access on LAN';
    wifiAccessClearBtn.style.display = info.hasAccessPassword ? '' : 'none';
  }

  wifiAccessClearBtn.addEventListener('click', async () => {
    if (!deps.onSaveWifi) return;
    wifiAccessClearBtn.disabled = true;
    wifiStatusEl.textContent = 'Clearing access password…';
    try {
      await deps.onSaveWifi({}, '');
      wifiStatusEl.textContent = 'Access password cleared.';
      syncWifiCard();
    } catch (err) {
      wifiStatusEl.textContent = `Clear failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      wifiAccessClearBtn.disabled = false;
    }
  });

  wifiSaveBtn.addEventListener('click', async () => {
    if (!deps.onSaveWifi) return;
    const patch: DeviceWifiPatch = {
      enabled: wifiEnabledEl.checked,
      hostname: wifiHostnameEl.value.trim(),
      apSsid: wifiApSsidEl.value.trim(),
      ssid: wifiSsidEl.value.trim(),
    };
    if (wifiApPassEl.value.length > 0) {
      patch.apPassword = wifiApPassEl.value;
    }
    if (wifiPassEl.value.length > 0) {
      patch.password = wifiPassEl.value;
    }
    wifiSaveBtn.disabled = true;
    wifiStatusEl.textContent = 'Saving…';
    try {
      const accessPw = wifiAccessPassEl.value.length > 0 ? wifiAccessPassEl.value : undefined;
      if (accessPw !== undefined) {
        await deps.onSaveWifi(patch, accessPw);
      } else {
        await deps.onSaveWifi(patch);
      }
      wifiApPassEl.value = '';
      wifiPassEl.value = '';
      wifiAccessPassEl.value = '';
      wifiStatusEl.textContent = 'Saved to board (reboot to apply AP/STA changes).';
      syncWifiCard();
    } catch (err) {
      wifiStatusEl.textContent = `Save failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      wifiSaveBtn.disabled = false;
    }
  });

  const motionCard = document.createElement('section');
  motionCard.className = 'card';
  motionCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Performance &amp; Acceleration</h2>
        <p class="card-subtitle">Lookahead planner speed, acceleration, and cornering (eieiai firmware)</p>
      </div>
      <span class="pill-badge" data-role="motion-badge">balanced</span>
    </div>
    <label class="field">
      <span class="field-label">Acceleration Preset</span>
      <select class="select" data-role="motion-preset">
        <option value="precision">Precision (fine detail, low vibration)</option>
        <option value="balanced">Balanced (recommended)</option>
        <option value="fast">Fast (quick drafts &amp; fills)</option>
        <option value="custom">Custom</option>
      </select>
    </label>
    <details class="pin-details" style="margin-top:8px;">
      <summary>Advanced Motion Limits</summary>
      <div class="grid-3">
        <label class="field">
          <span class="field-label">Max Speed (sps)</span>
          <input class="input mono" type="number" min="50" max="25000" step="50" data-role="motion-speed" />
        </label>
        <label class="field">
          <span class="field-label">Max Accel (sps²)</span>
          <input class="input mono" type="number" min="100" max="100000" step="100" data-role="motion-accel" />
        </label>
        <label class="field">
          <span class="field-label">Junction Dev (µm)</span>
          <input class="input mono" type="number" min="1" max="1000" step="1" data-role="motion-jd" />
        </label>
      </div>
    </details>
  `;

  const motionBadge = motionCard.querySelector<HTMLElement>('[data-role="motion-badge"]')!;
  const motionPresetEl = motionCard.querySelector<HTMLSelectElement>('[data-role="motion-preset"]')!;
  const motionSpeedEl = motionCard.querySelector<HTMLInputElement>('[data-role="motion-speed"]')!;
  const motionAccelEl = motionCard.querySelector<HTMLInputElement>('[data-role="motion-accel"]')!;
  const motionJdEl = motionCard.querySelector<HTMLInputElement>('[data-role="motion-jd"]')!;

  motionPresetEl.addEventListener('change', () => {
    const id = motionPresetEl.value as MotionPresetId;
    const nextMotion = createMotionSettingsPreset(id);
    const cur = deps.getSettings();
    deps.onSettingsChange({ ...cur, motion: nextMotion });
    syncAll();
  });

  for (const el of [motionSpeedEl, motionAccelEl, motionJdEl]) {
    el.addEventListener('change', () => {
      const nums = {
        maxSpeedSps: Math.max(50, Math.round(Number(motionSpeedEl.value) || 2000)),
        maxAccelSps2: Math.max(100, Math.round(Number(motionAccelEl.value) || 8000)),
        junctionDeviation: Math.max(1, Math.round(Number(motionJdEl.value) || 50)),
      };
      const preset = inferMotionPreset(nums);
      const cur = deps.getSettings();
      deps.onSettingsChange({ ...cur, motion: { preset, ...nums } });
      motionPresetEl.value = preset;
      motionBadge.textContent = preset;
    });
  }

  root.append(connCard, wifiCard, servoCard, m1Card.card, m2Card.card, motionCard, geoCard, jogCard);

  function applyProgressiveDisclosure(s: MachineSettings): void {
    const session = deps.getSession();
    const profileId = s.machineProfile ?? 'eggduino-uno';
    const preset = MACHINE_PROFILE_PRESETS.find((p) => p.id === profileId);
    if (preset) machineProfileHintEl.textContent = preset.transportHint;
    const isGcode = isGcodeMachineProfile(profileId) || Boolean(session?.grblClient);
    const isEieiai = isEieiaiMachineProfile(profileId) || session?.result.profileId === 'eieiai';

    ebbServoGrid.style.display = isGcode ? 'none' : '';
    ebbServoInvertRow.style.display = isGcode ? 'none' : '';
    gcodeServoGrid.style.display = isGcode ? '' : 'none';
    eieiaiRateUpField.style.display = !isGcode && isEieiai ? '' : 'none';
    eieiaiRateDownField.style.display = !isGcode && isEieiai ? '' : 'none';
    servoHintEl.style.display = isGcode ? 'none' : '';
    motionCard.style.display = !isGcode && isEieiai ? '' : 'none';
    const isCustomGcodePen = (s.gcode?.penMode ?? 'servo-s') === 'custom';
    gcodeNumUpField.style.display = isCustomGcodePen ? 'none' : '';
    gcodeNumDownField.style.display = isCustomGcodePen ? 'none' : '';
    gcodeCustomUpField.style.display = isCustomGcodePen ? '' : 'none';
    gcodeCustomDownField.style.display = isCustomGcodePen ? '' : 'none';
  }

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
    rateUpEl.value = String(s.servo.raiseRate ?? 0);
    rateDownEl.value = String(s.servo.lowerRate ?? 0);
    servoInvertEl.checked = s.servo.invertDirection;
    servoPinEl.value = s.servo.pin;
    servoPinBadge.textContent = s.servo.pin;
    const gc = s.gcode ?? createDefaultGcodeSettings();
    gcodePenModeEl.value = gc.penMode;
    gcodePenUpEl.value = String(gc.penUpValue);
    gcodePenDownEl.value = String(gc.penDownValue);
    gcodeCustomUpEl.value = gc.customPenUpCmd ?? 'M280 P0 S90';
    gcodeCustomDownEl.value = gc.customPenDownCmd ?? 'M280 P0 S40';
    gcodeFeedEl.value = String(gc.feedRateDegPerMin);
    const mot = s.motion ?? createMotionSettingsPreset('balanced');
    motionPresetEl.value = mot.preset;
    motionBadge.textContent = mot.preset;
    motionSpeedEl.value = String(mot.maxSpeedSps);
    motionAccelEl.value = String(mot.maxAccelSps2);
    motionJdEl.value = String(mot.junctionDeviation);
    applyProgressiveDisclosure(s);
    syncWifiCard();
    updateJogReadouts();
  }

  function refreshConnectionState(): void {
    const session = deps.getSession();
    if (session) {
      const profile = PROFILES[session.result.profileId];
      const isWifi = session.connectionKind === 'wifi';
      connBadge.textContent = isWifi ? 'Connected · Wi-Fi' : 'Connected · USB';
      const baseDetail = session.grblClient
        ? `G-Code (${session.result.identityLine ?? 'Grbl/FluidNC'}) · USB · ${session.result.baud} baud`
        : isWifi
          ? `${profile.label} · Wi-Fi${session.wifiHost ? ` (${session.wifiHost})` : ''} · ${session.result.identityLine ?? 'Detected'}`
          : `${profile.label} · USB (${session.result.baud} baud) · ${session.result.identityLine ?? 'Detected'}`;
      const cfgNote = deps.getConfigStatus?.();
      connDetails.textContent = cfgNote ? `${baseDetail} · ${cfgNote}` : baseDetail;
      grblSyncRow.style.display = session.grblClient ? '' : 'none';
    } else {
      connBadge.textContent = 'Disconnected';
      connDetails.textContent = 'No device connected. Use Connect in the top bar.';
      grblSyncRow.style.display = 'none';
    }
    applyProgressiveDisclosure(deps.getSettings());
    syncWifiVisibility();
  }

  function syncFromDeviceStatus(status: DeviceLiveStatus): void {
    motorsEnabled = status.motorsEnabled;
    penIsDown = status.penDown;
    if (status.wifiMode === 'sta' && status.ip) {
      wifiLiveIpEl.innerHTML = '';
      const link = document.createElement('a');
      link.href = `http://${status.ip}/`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = `STA · ${status.ip}`;
      link.style.color = 'inherit';
      wifiLiveIpEl.appendChild(link);
    } else if (status.wifiMode === 'sta_connecting') {
      wifiLiveIpEl.textContent = 'STA connecting…';
    } else if (status.wifiMode === 'ap') {
      wifiLiveIpEl.textContent = `AP · ${status.ip || '192.168.4.1'}`;
    } else if (status.wifiMode === 'off') {
      wifiLiveIpEl.textContent = 'Wi-Fi OFF';
    }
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
