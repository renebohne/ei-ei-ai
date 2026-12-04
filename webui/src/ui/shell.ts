import { EbbCommandError, type EbbClient } from '../ebb/client.js';
import type { GrblClient } from '../gcode/grbl-client.js';
import type { ObjectProfileStore } from '../persist/object-profile-store.js';
import type { DetectionResult } from '../profiles/detect.js';
import {
  parseConfigBundle,
  serializeConfigBundle,
} from '../profiles/config-io.js';
import {
  MACHINE_PROFILE_PRESETS,
  boardToMachineProfileId,
  createDefaultMachineSettings,
  createMachineSettingsForProfile,
  isEieiaiMachineProfile,
  isGcodeMachineProfile,
  type MachineProfileId,
  type MachineSettings,
} from '../profiles/machine-settings.js';
import {
  deviceConfigToMachineSettings,
  machineSettingsToDeviceConfig,
  type DeviceMachineConfig,
  type DeviceWifiConfig,
  type DeviceWifiPatch,
} from '../profiles/json-channel.js';
import { PROFILES } from '../profiles/profiles.js';
import { createFlasherTab } from './flasher-tab.js';
import { createMainTab } from './main-tab.js';
import { createSettingsTab } from './settings-tab.js';

export interface MachineSession {
  result: DetectionResult;
  client: EbbClient;
  grblClient?: GrblClient;
  transport?: { close: () => Promise<void> };
  connectionKind?: 'usb' | 'wifi';
  wifiHost?: string;
}

export interface ShellOptions {
  target: HTMLElement;
  connect: () => Promise<MachineSession>;
  connectWifi?: (host: string) => Promise<MachineSession>;
  objectProfiles?: ObjectProfileStore;
}

export interface ShellController {
  activeTab: () => 'main' | 'settings' | 'flasher';
  selectTab: (tab: 'main' | 'settings' | 'flasher') => void;
}

export function createShell(options: ShellOptions): ShellController {
  const { target } = options;

  let currentTab: 'main' | 'settings' | 'flasher' = 'main';
  let session: MachineSession | null = null;
  let settings: MachineSettings = {
    ...createDefaultMachineSettings('eggduino-legacy'),
    machineProfile: 'auto',
  };
  let connectionError: string | null = null;
  let lastLiveStatus: {
    state: string;
    motorsEnabled: boolean;
    penDown: boolean;
    eggSteps: number;
    armSteps: number;
    wifiMode?: 'off' | 'ap' | 'sta_connecting' | 'sta';
    ip?: string;
    storageFreeBytes?: number;
    storageTotalBytes?: number;
    jobState?: 'idle' | 'running' | 'paused';
    jobName?: string;
    jobBytesDone?: number;
    jobBytesTotal?: number;
  } | null = null;
  let knownMotorsEnabled = false;
  let deviceSupportsWifi = false;
  let deviceSupportsJobStorage = false;
  let deviceHasAccessPassword = false;
  let deviceWifiConfig: DeviceWifiConfig | null = null;
  let deviceConfigStatus: string | null = null;
  let autoConnectMode: 'auto' | 'auto-wifi' | null = 'auto';
  let statusPollTimer: ReturnType<typeof setInterval> | null = null;
  let statusPollBusy = false;
  let detachSessionDisconnect: (() => void) | null = null;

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
      <button type="button" class="btn btn-sm" data-role="cfg-export" aria-label="Save Project" title="Save Project (.json) — artwork, layers, pens &amp; machine settings" style="padding:5px 8px;display:inline-flex;align-items:center;justify-content:center;">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
      </button>
      <label class="btn btn-sm" aria-label="Load Project" title="Load Project (.json)" style="cursor:pointer;padding:5px 8px;display:inline-flex;align-items:center;justify-content:center;">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <input type="file" accept=".json,application/json" data-role="cfg-import" hidden />
      </label>
      <select class="select" data-role="top-machine-profile" title="Select Machine Profile (or Auto-detect on USB/Wi-Fi connect)" style="width:auto;max-width:210px;padding:4px 8px;font-size:12px;">
        ${MACHINE_PROFILE_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}
      </select>
      <input class="input mono" type="text" data-role="top-wifi-host" value="eieiai.local" placeholder="eieiai.local or IP" title="Hostname or IP address for Wi-Fi connection" style="display:none;width:155px;padding:4px 8px;font-size:12px;" />
      <span class="status-pill" data-role="status-pill" tabindex="0" title="Disconnected" aria-label="Disconnected">
        <span class="status-dot"></span>
        <span data-role="status-via" style="display:none;font-size:11px;font-weight:600;margin-left:5px;"></span>
        <span class="status-tooltip" role="tooltip" data-role="status-text">Disconnected</span>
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
  const statusViaEl = topbar.querySelector<HTMLElement>('[data-role="status-via"]')!;
  const statusText = topbar.querySelector<HTMLElement>('[data-role="status-text"]')!;
  const topMachineProfileEl = topbar.querySelector<HTMLSelectElement>('[data-role="top-machine-profile"]')!;
  const topWifiHostEl = topbar.querySelector<HTMLInputElement>('[data-role="top-wifi-host"]')!;
  const topConnectBtn = topbar.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;

  function syncTopWifiInput(): void {
    const show = topMachineProfileEl.value === 'auto-wifi' && !session;
    topWifiHostEl.style.display = show ? '' : 'none';
  }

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
    getMotorsEnabled: () => knownMotorsEnabled,
    onMotorsEnabledChanged: (enabled) => {
      knownMotorsEnabled = enabled;
      if (lastLiveStatus) {
        lastLiveStatus = { ...lastLiveStatus, motorsEnabled: enabled };
      }
      refreshStatusUI();
    },
    onHardwareStateChanged: () => {
      refreshStatusUI();
      void refreshDeviceStatus();
    },
    getDeviceJobInfo: () => ({
      supported: deviceSupportsJobStorage,
      storageFreeBytes: lastLiveStatus?.storageFreeBytes,
      storageTotalBytes: lastLiveStatus?.storageTotalBytes,
      jobState: lastLiveStatus?.jobState,
      jobName: lastLiveStatus?.jobName,
      jobBytesDone: lastLiveStatus?.jobBytesDone,
      jobBytesTotal: lastLiveStatus?.jobBytesTotal,
    }),
  });

  const settingsTab = createSettingsTab({
    getSettings: () => settings,
    onSettingsChange: (next) => {
      const profileSwitched = next.machineProfile !== settings.machineProfile;
      const prevDev = machineSettingsToDeviceConfig(settings);
      settings = next;
      mainTab.onSettingsChanged();
      if (
        !profileSwitched &&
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
    getWifiInfo: () => ({
      supported: deviceSupportsWifi,
      config: deviceWifiConfig,
      hasAccessPassword: deviceHasAccessPassword,
    }),
    getConfigStatus: () => deviceConfigStatus,
    onSaveWifi: async (patch: DeviceWifiPatch, accessPassword?: string) => {
      if (!session || typeof session.client.sendJson !== 'function') {
        throw new Error('Not connected to an Ei-Ei-Ai device.');
      }
      const configPatch: { wifi?: DeviceWifiPatch; accessPassword?: string } = {};
      if (Object.keys(patch).length > 0) {
        configPatch.wifi = patch;
      }
      if (accessPassword !== undefined) {
        configPatch.accessPassword = accessPassword;
      }
      const res = await session.client.sendJson({
        cmd: 'config.set',
        persist: true,
        config: configPatch,
      });
      if (!res.ok) {
        throw new Error(res.error);
      }
      if (accessPassword !== undefined && accessPassword.length > 0) {
        await session.client.sendJson({ cmd: 'auth', password: accessPassword }).catch(() => {});
      }
      const cfgRes = await session.client.sendJson({ cmd: 'config.get' });
      if (cfgRes.ok && cfgRes.cmd === 'config.get') {
        deviceWifiConfig = cfgRes.config.wifi ?? deviceWifiConfig;
        deviceHasAccessPassword = Boolean(cfgRes.config.hasAccessPassword);
      }
    },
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
    a.download = 'eggbot-project.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  topMachineProfileEl.value = settings.machineProfile ?? 'auto';
  topMachineProfileEl.addEventListener('change', () => {
    const id = topMachineProfileEl.value as MachineProfileId;
    autoConnectMode = id === 'auto' || id === 'auto-wifi' ? id : null;
    settings = createMachineSettingsForProfile(id);
    settingsTab.syncSettingsUI();
    mainTab.onSettingsChanged();
    refreshStatusUI();
  });

  cfgImportEl.addEventListener('change', async () => {
    const file = cfgImportEl.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = parseConfigBundle(text);
      settings = bundle.machine;
      topMachineProfileEl.value = settings.machineProfile ?? 'auto';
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
    let label = 'Disconnected';
    if (session) {
      const profile = PROFILES[session.result.profileId];
      const isWifi = session.connectionKind === 'wifi';
      const viaShort = isWifi ? 'Wi-Fi' : 'USB';
      const viaDetail = isWifi && session.wifiHost ? `Wi-Fi (${session.wifiHost})` : viaShort;
      statusViaEl.textContent = viaShort;
      statusViaEl.style.display = '';
      statusPill.classList.add('is-connected');
      if (mainTab.isPlotRunning()) {
        label = `${profile.label} · ${viaDetail} · RUNNING · Motors ON`;
      } else if (lastLiveStatus) {
        const motorLabel = lastLiveStatus.motorsEnabled ? 'Motors ON' : 'Motors OFF';
        label = `${profile.label} · ${viaDetail} · ${lastLiveStatus.state} · ${motorLabel}`;
        if (lastLiveStatus.state === 'ESTOP' || lastLiveStatus.state === 'FAULT') {
          statusPill.classList.add('is-error');
        }
      } else {
        label = isWifi
          ? `${profile.label} · ${viaDetail}`
          : `${profile.label} · ${viaDetail} · ${profile.baud}`;
      }
      topConnectBtn.textContent = 'Disconnect';
      topConnectBtn.classList.remove('btn-primary');
    } else if (connectionError) {
      statusViaEl.textContent = '';
      statusViaEl.style.display = 'none';
      statusPill.classList.add('is-error');
      label = connectionError;
      topConnectBtn.textContent = 'Connect';
      topConnectBtn.classList.add('btn-primary');
    } else {
      statusViaEl.textContent = '';
      statusViaEl.style.display = 'none';
      topConnectBtn.textContent = 'Connect';
      topConnectBtn.classList.add('btn-primary');
    }
    statusText.textContent = label;
    statusPill.title = label;
    statusPill.setAttribute('aria-label', label);
    syncTopWifiInput();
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
          wifiMode: st.wifiMode,
          ip: st.ip,
          storageFreeBytes: st.storageFreeBytes,
          storageTotalBytes: st.storageTotalBytes,
          jobState: st.jobState,
          jobName: st.jobName,
          jobBytesDone: st.jobBytesDone,
          jobBytesTotal: st.jobBytesTotal,
        };
        knownMotorsEnabled = st.motorsEnabled;
        settingsTab.syncFromDeviceStatus(lastLiveStatus);
        refreshStatusUI();
      }
    } catch (err) {
      if (
        (err instanceof EbbCommandError && err.kind === 'disconnected') ||
        session?.client.state === 'error'
      ) {
        handleUnexpectedDisconnect();
      }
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

  async function handleConnect(
    connectFn: () => Promise<MachineSession> = options.connect,
  ): Promise<void> {
    connectionError = null;
    lastLiveStatus = null;
    knownMotorsEnabled = false;
    deviceSupportsWifi = false;
    deviceSupportsJobStorage = false;
    deviceHasAccessPassword = false;
    deviceWifiConfig = null;
    deviceConfigStatus = null;
    topConnectBtn.disabled = true;
    statusText.textContent = 'Connecting…';
    try {
      session = await connectFn();
      if (typeof session.client.onDisconnect === 'function') {
        const connectedSession = session;
        detachSessionDisconnect = session.client.onDisconnect(() => {
          if (session === connectedSession) {
            handleUnexpectedDisconnect();
          }
        });
      }
      const curProfile = settings.machineProfile ?? 'auto';
      const profileMatchesDevice =
        session.grblClient
          ? isGcodeMachineProfile(curProfile)
          : session.result.profileId === 'eieiai'
            ? isEieiaiMachineProfile(curProfile)
            : session.result.profileId === 'ebb3'
              ? curProfile === 'ebb-original'
              : curProfile === 'eggduino-uno';
      const shouldResolveProfile =
        curProfile === 'auto' || curProfile === 'auto-wifi' || !profileMatchesDevice;
      if (shouldResolveProfile) {
        const detectedProfile: MachineProfileId = session.grblClient
          ? 'fluidnc-mks'
          : session.result.profileId === 'eieiai'
            ? 'eieiai-uno'
            : session.result.profileId === 'ebb3'
              ? 'ebb-original'
              : 'eggduino-uno';
        settings = { ...settings, machineProfile: detectedProfile };
        topMachineProfileEl.value = detectedProfile;
        settingsTab.syncSettingsUI();
      }
      if (
        session.result.profileId === 'eieiai' &&
        typeof session.client.sendJson === 'function'
      ) {
        try {
          let hello = await session.client.sendJson({ cmd: 'hello' }).catch(() => null);
          if (!hello || !hello.ok) {
            await new Promise((r) => setTimeout(r, 600));
            hello = await session.client.sendJson({ cmd: 'hello' });
          }
          if (hello.ok && hello.cmd === 'hello') {
            deviceSupportsWifi = Boolean(hello.wifi);
            deviceSupportsJobStorage = hello.capabilities.includes('job-storage');
            if (hello.authRequired && typeof window !== 'undefined' && typeof window.prompt === 'function') {
              const pw = window.prompt('This controller is password-protected. Enter device password:');
              if (pw !== null) {
                const authRes = await session.client.sendJson({ cmd: 'auth', password: pw });
                if (!authRes.ok) {
                  connectionError = 'Invalid device password';
                }
              }
            }
            if (shouldResolveProfile && hello.board) {
              const boardProfile = boardToMachineProfileId(hello.board);
              const preset = createMachineSettingsForProfile(boardProfile);
              settings = {
                ...preset,
                geometry: settings.geometry,
                motion: settings.motion,
              };
              topMachineProfileEl.value = boardProfile;
              settingsTab.syncSettingsUI();
            }
          }
          let res = await session.client.sendJson({ cmd: 'config.get' }, 3000).catch(() => null);
          if (!res) {
            await new Promise((r) => setTimeout(r, 300));
            res = await session.client.sendJson({ cmd: 'config.get' }, 3000);
          }
          if (res.ok && res.cmd === 'config.get') {
            deviceWifiConfig = res.config.wifi ?? null;
            deviceHasAccessPassword = Boolean(res.config.hasAccessPassword);
            deviceConfigStatus = `Config: ${res.configSource} (M1 inv=${Boolean(res.config.motor1.invertDirection)}, M2 inv=${Boolean(res.config.motor2.invertDirection)})`;
            settings = {
              ...deviceConfigToMachineSettings(res.config, settings),
              machineProfile: settings.machineProfile,
            };
            topMachineProfileEl.value = settings.machineProfile ?? 'eieiai-uno';
            settingsTab.syncSettingsUI();
            mainTab.onSettingsChanged();
          } else {
            deviceConfigStatus = `Config sync failed: ${res.ok ? res.cmd : res.error}`;
          }
        } catch (err) {
          deviceConfigStatus = `Config sync error: ${err instanceof Error ? err.message : String(err)}`;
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

  function clearSessionState(): void {
    detachSessionDisconnect?.();
    detachSessionDisconnect = null;
    stopStatusPolling();
    lastLiveStatus = null;
    knownMotorsEnabled = false;
    deviceSupportsWifi = false;
    deviceSupportsJobStorage = false;
    deviceHasAccessPassword = false;
    deviceWifiConfig = null;
    deviceConfigStatus = null;
  }

  function handleUnexpectedDisconnect(reason?: string): void {
    if (!session) return;
    const active = session;
    session = null;
    clearSessionState();
    void active.transport?.close().catch(() => {});
    connectionError =
      reason ??
      (active.connectionKind === 'wifi'
        ? 'Wi-Fi device disconnected'
        : 'USB device disconnected');
    if (autoConnectMode) {
      settings = { ...settings, machineProfile: autoConnectMode };
      topMachineProfileEl.value = autoConnectMode;
      syncTopWifiInput();
      settingsTab.syncSettingsUI();
    }
    refreshStatusUI();
  }

  async function handleDisconnect(): Promise<void> {
    clearSessionState();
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
    if (autoConnectMode) {
      settings = { ...settings, machineProfile: autoConnectMode };
      topMachineProfileEl.value = autoConnectMode;
      syncTopWifiInput();
      settingsTab.syncSettingsUI();
    }
    refreshStatusUI();
  }

  topMachineProfileEl.addEventListener('change', () => {
    syncTopWifiInput();
  });

  topWifiHostEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !session) {
      topConnectBtn.click();
    }
  });

  topConnectBtn.addEventListener('click', () => {
    if (session) {
      void handleDisconnect();
      return;
    }
    if (topMachineProfileEl.value === 'auto-wifi' && options.connectWifi) {
      const host = topWifiHostEl.value.trim() || 'eieiai.local';
      void handleConnect(() => options.connectWifi!(host));
      return;
    }
    void handleConnect();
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
