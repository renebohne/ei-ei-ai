import type { EbbClient } from '../ebb/client.js';
import type { ObjectProfileStore } from '../persist/object-profile-store.js';
import type { DetectionResult } from '../profiles/detect.js';
import {
  parseConfigBundle,
  serializeConfigBundle,
} from '../profiles/config-io.js';
import {
  createDefaultMachineSettings,
  type MachineSettings,
} from '../profiles/machine-settings.js';
import {
  deviceConfigToMachineSettings,
  machineSettingsToDeviceConfig,
  type DeviceMachineConfig,
} from '../profiles/json-channel.js';
import { PROFILES } from '../profiles/profiles.js';
import { createFlasherTab } from './flasher-tab.js';
import { createMainTab } from './main-tab.js';
import { createSettingsTab } from './settings-tab.js';

export interface MachineSession {
  result: DetectionResult;
  client: EbbClient;
  transport?: { close: () => Promise<void> };
}

export interface ShellOptions {
  target: HTMLElement;
  connect: () => Promise<MachineSession>;
  objectProfiles?: ObjectProfileStore;
}

export interface ShellController {
  activeTab: () => 'main' | 'settings' | 'flasher';
  selectTab: (tab: 'main' | 'settings' | 'flasher') => void;
}

export function createShell(options: ShellOptions): ShellController {
  const { target, connect } = options;

  let currentTab: 'main' | 'settings' | 'flasher' = 'main';
  let session: MachineSession | null = null;
  let settings: MachineSettings = createDefaultMachineSettings('eggduino-legacy');
  let connectionError: string | null = null;
  let lastLiveStatus: {
    state: string;
    motorsEnabled: boolean;
    penDown: boolean;
    eggSteps: number;
    armSteps: number;
  } | null = null;
  let statusPollTimer: ReturnType<typeof setInterval> | null = null;
  let statusPollBusy = false;

  function diffDeviceConfig(
    prev: DeviceMachineConfig,
    next: DeviceMachineConfig,
  ): Partial<DeviceMachineConfig> {
    const diff: Partial<DeviceMachineConfig> = {};
    if (prev.eggAxis !== next.eggAxis) diff.eggAxis = next.eggAxis;
    if (JSON.stringify(prev.motor1) !== JSON.stringify(next.motor1)) diff.motor1 = next.motor1;
    if (JSON.stringify(prev.motor2) !== JSON.stringify(next.motor2)) diff.motor2 = next.motor2;
    if (JSON.stringify(prev.servo) !== JSON.stringify(next.servo)) diff.servo = next.servo;
    if (JSON.stringify(prev.motion) !== JSON.stringify(next.motion)) diff.motion = next.motion;
    if (JSON.stringify(prev.safety) !== JSON.stringify(next.safety)) diff.safety = next.safety;
    return diff;
  }

  target.innerHTML = '';

  // ── Top Bar ──────────────────────────────────────────────────────────────
  const topbar = document.createElement('header');
  topbar.className = 'topbar';
  topbar.innerHTML = `
    <div class="topbar-brand">
      <div class="brand-mark">E</div>
      <span>Ei-Ei-Ai</span>
    </div>
    <nav class="tab-switcher" role="tablist" aria-label="Workspace">
      <button type="button" class="tab-btn" role="tab" aria-selected="true" data-tab="main">Main</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="settings">Settings</button>
      <button type="button" class="tab-btn" role="tab" aria-selected="false" data-tab="flasher">Flasher</button>
    </nav>
    <div class="topbar-status">
      <button type="button" class="btn btn-sm" data-role="cfg-export" title="Save all settings, pens &amp; preferences as JSON">Save Config</button>
      <label class="btn btn-sm" style="cursor:pointer;" title="Load saved JSON configuration">
        Load Config
        <input type="file" accept=".json,application/json" data-role="cfg-import" hidden />
      </label>
      <span class="status-pill" data-role="status-pill">
        <span class="status-dot"></span>
        <span data-role="status-text">Disconnected</span>
      </span>
      <button type="button" class="btn btn-sm btn-primary" data-role="top-connect">Connect</button>
    </div>
  `;

  const mainTabBtn = topbar.querySelector<HTMLButtonElement>('[data-tab="main"]')!;
  const settingsTabBtn = topbar.querySelector<HTMLButtonElement>('[data-tab="settings"]')!;
  const flasherTabBtn = topbar.querySelector<HTMLButtonElement>('[data-tab="flasher"]')!;
  const cfgExportBtn = topbar.querySelector<HTMLButtonElement>('[data-role="cfg-export"]')!;
  const cfgImportEl = topbar.querySelector<HTMLInputElement>('[data-role="cfg-import"]')!;
  const statusPill = topbar.querySelector<HTMLElement>('[data-role="status-pill"]')!;
  const statusText = topbar.querySelector<HTMLElement>('[data-role="status-text"]')!;
  const topConnectBtn = topbar.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;

  // ── Tab Panels ───────────────────────────────────────────────────────────
  const mainPanel = document.createElement('main');
  mainPanel.className = 'tab-panel';
  mainPanel.setAttribute('role', 'tabpanel');

  const settingsPanel = document.createElement('main');
  settingsPanel.className = 'tab-panel';
  settingsPanel.setAttribute('role', 'tabpanel');
  settingsPanel.hidden = true;

  const flasherPanel = document.createElement('main');
  flasherPanel.className = 'tab-panel';
  flasherPanel.setAttribute('role', 'tabpanel');
  flasherPanel.hidden = true;

  const mainTab = createMainTab({
    getSettings: () => settings,
    getSession: () => session,
    onHardwareStateChanged: () => {
      refreshStatusUI();
      void refreshDeviceStatus();
    },
  });

  const settingsTab = createSettingsTab({
    getSettings: () => settings,
    onSettingsChange: (next) => {
      const prevDev = machineSettingsToDeviceConfig(settings);
      settings = next;
      mainTab.onSettingsChanged();
      if (
        session?.result.profileId === 'eieiai' &&
        typeof session.client.sendJson === 'function'
      ) {
        const nextDev = machineSettingsToDeviceConfig(next);
        const patch = diffDeviceConfig(prevDev, nextDev);
        if (Object.keys(patch).length > 0) {
          void session.client
            .sendJson({
              cmd: 'config.set',
              persist: true,
              config: patch,
            })
            .catch(() => {});
        }
      }
    },
    getSession: () => session,
    onConnectClick: () => void handleConnect(),
    onDisconnectClick: () => void handleDisconnect(),
  });

  const flasherTab = createFlasherTab({
    getSession: () => session,
    onBeforeFlash: () => handleDisconnect(),
  });

  cfgExportBtn.addEventListener('click', () => {
    const state = mainTab.exportSessionState();
    const json = serializeConfigBundle({
      version: 1,
      machine: settings,
      ...state,
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'eggbot-config.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  cfgImportEl.addEventListener('change', async () => {
    const file = cfgImportEl.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = parseConfigBundle(text);
      settings = bundle.machine;
      settingsTab.syncSettingsUI();
      mainTab.applySessionState(bundle);
    } catch (err) {
      connectionError =
        err instanceof Error ? err.message : 'Failed to load configuration.';
      refreshStatusUI();
    } finally {
      cfgImportEl.value = '';
    }
  });

  mainPanel.appendChild(mainTab.element);
  settingsPanel.appendChild(settingsTab.element);
  flasherPanel.appendChild(flasherTab.element);
  target.append(topbar, mainPanel, settingsPanel, flasherPanel);

  function refreshStatusUI(): void {
    statusPill.classList.remove('is-connected', 'is-error');
    if (session) {
      const profile = PROFILES[session.result.profileId];
      statusPill.classList.add('is-connected');
      if (mainTab.isPlotRunning()) {
        statusText.textContent = `${profile.label} · RUNNING · Motors ON`;
      } else if (lastLiveStatus) {
        const motorLabel = lastLiveStatus.motorsEnabled ? 'Motors ON' : 'Motors OFF';
        statusText.textContent = `${profile.label} · ${lastLiveStatus.state} · ${motorLabel}`;
        if (lastLiveStatus.state === 'ESTOP' || lastLiveStatus.state === 'FAULT') {
          statusPill.classList.add('is-error');
        }
      } else {
        statusText.textContent = `${profile.label} · ${profile.baud}`;
      }
      topConnectBtn.textContent = 'Disconnect';
      topConnectBtn.classList.remove('btn-primary');
    } else if (connectionError) {
      statusPill.classList.add('is-error');
      statusText.textContent = connectionError;
      topConnectBtn.textContent = 'Connect';
      topConnectBtn.classList.add('btn-primary');
    } else {
      statusText.textContent = 'Disconnected';
      topConnectBtn.textContent = 'Connect';
      topConnectBtn.classList.add('btn-primary');
    }
    mainTab.refreshConnectionState();
    settingsTab.refreshConnectionState();
  }

  async function refreshDeviceStatus(): Promise<void> {
    if (
      !session ||
      session.result.profileId !== 'eieiai' ||
      typeof session.client.sendJson !== 'function' ||
      mainTab.isPlotRunning() ||
      statusPollBusy
    ) {
      return;
    }
    statusPollBusy = true;
    try {
      const st = await session.client.sendJson({ cmd: 'status' });
      if (st && st.ok && st.cmd === 'status') {
        lastLiveStatus = {
          state: st.state,
          motorsEnabled: st.motorsEnabled,
          penDown: st.penDown,
          eggSteps: st.eggSteps,
          armSteps: st.armSteps,
        };
        settingsTab.syncFromDeviceStatus(lastLiveStatus);
        refreshStatusUI();
      }
    } catch {
      // Ignore transient poll errors while busy/disconnecting.
    } finally {
      statusPollBusy = false;
    }
  }

  function stopStatusPolling(): void {
    if (statusPollTimer !== null) {
      clearInterval(statusPollTimer);
      statusPollTimer = null;
    }
  }

  function startStatusPolling(): void {
    stopStatusPolling();
    if (
      session?.result.profileId === 'eieiai' &&
      typeof session.client.sendJson === 'function'
    ) {
      statusPollTimer = setInterval(() => {
        void refreshDeviceStatus();
      }, 1500);
    }
  }

  async function handleConnect(): Promise<void> {
    connectionError = null;
    lastLiveStatus = null;
    topConnectBtn.disabled = true;
    statusText.textContent = 'Connecting…';
    try {
      session = await connect();
      if (
        session.result.profileId === 'eieiai' &&
        typeof session.client.sendJson === 'function'
      ) {
        try {
          const res = await session.client.sendJson({ cmd: 'config.get' });
          if (res.ok && res.cmd === 'config.get') {
            settings = deviceConfigToMachineSettings(res.config, settings);
            settingsTab.syncSettingsUI();
            mainTab.onSettingsChanged();
          }
        } catch {
          // Device may have JSON channel disabled; keep local settings.
        }
        await refreshDeviceStatus();
        startStatusPolling();
      }
    } catch (err) {
      session = null;
      lastLiveStatus = null;
      stopStatusPolling();
      connectionError = err instanceof Error ? err.message : 'Connection failed';
    } finally {
      topConnectBtn.disabled = false;
      refreshStatusUI();
    }
  }

  async function handleDisconnect(): Promise<void> {
    stopStatusPolling();
    lastLiveStatus = null;
    if (session) {
      const active = session;
      session = null;
      try {
        await active.client.stop();
      } catch {
        // Ignore stop errors during disconnect
      }
      try {
        await active.transport?.close();
      } catch {
        // Ignore close errors during disconnect
      }
    }
    connectionError = null;
    refreshStatusUI();
  }

  topConnectBtn.addEventListener('click', () => {
    if (session) void handleDisconnect();
    else void handleConnect();
  });

  function selectTab(tab: 'main' | 'settings' | 'flasher'): void {
    currentTab = tab;
    const isMain = tab === 'main';
    const isSettings = tab === 'settings';
    const isFlasher = tab === 'flasher';
    mainPanel.hidden = !isMain;
    settingsPanel.hidden = !isSettings;
    flasherPanel.hidden = !isFlasher;
    mainTabBtn.setAttribute('aria-selected', String(isMain));
    settingsTabBtn.setAttribute('aria-selected', String(isSettings));
    flasherTabBtn.setAttribute('aria-selected', String(isFlasher));
    if (isSettings) {
      void refreshDeviceStatus();
    }
  }

  mainTabBtn.addEventListener('click', () => selectTab('main'));
  settingsTabBtn.addEventListener('click', () => selectTab('settings'));
  flasherTabBtn.addEventListener('click', () => selectTab('flasher'));

  refreshStatusUI();

  return {
    activeTab: () => currentTab,
    selectTab,
  };
}
