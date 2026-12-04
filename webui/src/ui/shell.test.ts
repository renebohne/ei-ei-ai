// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { createShell } from './shell.js';
import { EbbClient } from '../ebb/client.js';
import { PROFILES } from '../profiles/profiles.js';
import { ResponseFramer } from '../transport/framing.js';
import { MockTransport } from '../transport/mock.js';

describe('createShell (2-tab modern shell)', () => {
  it('renders Main and Settings tabs and switches between them', () => {
    const root = document.createElement('div');
    const shell = createShell({
      target: root,
      connect: vi.fn(),
    });

    expect(shell.activeTab()).toBe('main');

    const mainBtn = root.querySelector<HTMLButtonElement>('[data-tab="main"]')!;
    const settingsBtn = root.querySelector<HTMLButtonElement>('[data-tab="settings"]')!;
    const panels = root.querySelectorAll<HTMLElement>('[role="tabpanel"]');

    expect(mainBtn.getAttribute('aria-selected')).toBe('true');
    expect(settingsBtn.getAttribute('aria-selected')).toBe('false');
    expect(panels[0].hidden).toBe(false);
    expect(panels[1].hidden).toBe(true);

    settingsBtn.click();
    expect(shell.activeTab()).toBe('settings');
    expect(panels[0].hidden).toBe(true);
    expect(panels[1].hidden).toBe(false);
  });

  it('connects and updates status pill, then disconnects cleanly', async () => {
    const root = document.createElement('div');
    const mockClient = {
      stop: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue({ lines: [], ok: true }),
      configurePen: vi.fn().mockResolvedValue(undefined),
    } as unknown as EbbClient;
    const closeTransport = vi.fn().mockResolvedValue(undefined);

    createShell({
      target: root,
      connect: async () => ({
        result: {
          profileId: 'eggduino-legacy',
          identityLine: 'Eggduino-Firmware 1.0',
          baud: 9600,
          fallback: false,
        },
        client: mockClient,
        transport: { close: closeTransport },
      }),
    });

    const connectBtn = root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;
    const statusText = root.querySelector<HTMLElement>('[data-role="status-text"]')!;

    expect(statusText.textContent).toBe('Disconnected');
    connectBtn.click();

    await vi.waitFor(() => {
      expect(statusText.textContent).toContain('9600');
    });
    expect(connectBtn.textContent).toBe('Disconnect');

    connectBtn.click();
    await vi.waitFor(() => {
      expect(statusText.textContent).toBe('Disconnected');
    });
    expect(mockClient.stop).toHaveBeenCalledTimes(1);
    expect(closeTransport).toHaveBeenCalledTimes(1);
  });

  it('recompiles Main hardware SM commands when Motor Axis Wiring is swapped in Settings', async () => {
    const root = document.createElement('div');
    const send = vi.fn().mockResolvedValue({ lines: [], ok: true });
    const mockClient = {
      stop: vi.fn().mockResolvedValue(undefined),
      send,
      configurePen: vi.fn().mockResolvedValue(undefined),
    } as unknown as EbbClient;

    createShell({
      target: root,
      connect: async () => ({
        result: {
          profileId: 'eggduino-legacy',
          identityLine: 'Eggduino-Firmware 1.0',
          baud: 9600,
          fallback: false,
        },
        client: mockClient,
        transport: { close: vi.fn().mockResolvedValue(undefined) },
      }),
    });

    // Connect
    root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!.click();
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-role="status-text"]')!.textContent).toContain('9600');
    });

    // Add a stamp in Main first (while default M1=egg, M2=arm)
    const stampSelect = root.querySelector<HTMLSelectElement>('[data-role="stamp-select"]')!;
    stampSelect.value = 'circle';
    stampSelect.dispatchEvent(new Event('change'));

    // Now switch to Settings and swap motors (M2=egg, M1=arm)
    root.querySelector<HTMLButtonElement>('[data-tab="settings"]')!.click();
    const axisSelect = root.querySelector<HTMLSelectElement>('[data-role="axis-wiring"]')!;
    axisSelect.value = 'motor2';
    axisSelect.dispatchEvent(new Event('change'));

    // Switch back to Main and run on hardware
    root.querySelector<HTMLButtonElement>('[data-tab="main"]')!.click();
    const plotBtn = root.querySelector<HTMLButtonElement>('[data-role="plot-start"]')!;
    plotBtn.click();

    await vi.waitFor(() => {
      const smCalls = send.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.startsWith('SM,'));
      expect(smCalls.length).toBeGreaterThan(0);
      // Verify large egg rotation steps go to M2 (last arg), not M1 (middle arg)
      const parsed = smCalls.map((s) => s.split(',').map(Number));
      const maxM1 = Math.max(...parsed.map((p) => Math.abs(p[2])));
      const maxM2 = Math.max(...parsed.map((p) => Math.abs(p[3])));
      expect(maxM2).toBeGreaterThan(maxM1);

      // Verify hardware run returns to park (0,0) after completion
      const netM1 = parsed.reduce((acc, p) => acc + p[2], 0);
      const netM2 = parsed.reduce((acc, p) => acc + p[3], 0);
      expect(netM1).toBe(0);
      expect(netM2).toBe(0);
    });

    // After plot starts (EM,1,1), button shows Disable Motors and toggles to Enable Motors on click
    const motorsBtn = root.querySelector<HTMLButtonElement>('[data-role="motors-disable"]')!;
    expect(motorsBtn.textContent).toBe('Disable Motors');
    motorsBtn.click();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('EM,0,0');
      expect(motorsBtn.textContent).toBe('Enable Motors');
    });
    motorsBtn.click();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('EM,1,1');
      expect(motorsBtn.textContent).toBe('Disable Motors');
    });
  });

  it('reveals host input when Auto-detect (Wi-Fi) is selected and connects via connectWifi', async () => {
    const root = document.createElement('div');
    const connectWifi = vi.fn().mockResolvedValue({
      result: {
        profileId: 'eieiai',
        identityLine: 'EBBv13_and_above eieiai-0.1.0',
        baud: 9600,
        fallback: false,
      },
      client: {
        send: vi.fn().mockResolvedValue(['OK']),
        stop: vi.fn().mockResolvedValue(undefined),
        configurePen: vi.fn().mockResolvedValue(undefined),
      } as unknown as EbbClient,
      transport: { close: vi.fn().mockResolvedValue(undefined) },
      connectionKind: 'wifi',
      wifiHost: '192.168.1.50',
    });

    createShell({
      target: root,
      connect: vi.fn(),
      connectWifi,
    });

    const profileEl = root.querySelector<HTMLSelectElement>('[data-role="top-machine-profile"]')!;
    const hostEl = root.querySelector<HTMLInputElement>('[data-role="top-wifi-host"]')!;
    expect(hostEl.style.display).toBe('none');

    profileEl.value = 'auto-wifi';
    profileEl.dispatchEvent(new Event('change'));
    expect(hostEl.style.display).toBe('');

    hostEl.value = '192.168.1.50';
    root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!.click();
    await vi.waitFor(() => {
      expect(connectWifi).toHaveBeenCalledWith('192.168.1.50');
      expect(root.querySelector('[data-role="status-via"]')?.textContent).toBe('Wi-Fi');
      expect(root.querySelector('[data-role="status-text"]')?.textContent).toContain('Wi-Fi (192.168.1.50)');
      expect(root.querySelector('[data-role="conn-badge"]')?.textContent).toBe('Connected · Wi-Fi');
    });
  });

  it('updates stale ebb-original profile to detected eieiai board on connect and restores auto on disconnect', async () => {
    const root = document.createElement('div');
    const sendJson = vi.fn().mockImplementation(async (req: { cmd: string }) => {
      if (req.cmd === 'hello') {
        return {
          ok: true,
          cmd: 'hello',
          protocol: 1,
          firmware: 'eieiai-0.1.0',
          board: 'esp32-d1-r32',
          mcu: 'esp32',
          wifi: true,
          capabilities: ['json'],
        };
      }
      if (req.cmd === 'status') {
        return {
          ok: true,
          cmd: 'status',
          state: 'IDLE',
          eggSteps: 0,
          armSteps: 0,
          queueDepth: 0,
          queueCap: 16,
          penDown: false,
          motorsEnabled: false,
        };
      }
      return { ok: false, cmd: req.cmd, error: 'unknown' };
    });
    const connect = vi.fn().mockResolvedValue({
      result: {
        profileId: 'eieiai',
        identityLine: 'EBBv13_and_above Protocol emulated by eieiai V0.1',
        baud: 9600,
        fallback: false,
      },
      client: {
        send: vi.fn().mockResolvedValue(['OK']),
        sendJson,
        stop: vi.fn().mockResolvedValue(undefined),
        configurePen: vi.fn().mockResolvedValue(undefined),
      } as unknown as EbbClient,
      transport: { close: vi.fn().mockResolvedValue(undefined) },
    });

    createShell({ target: root, connect });
    const profileEl = root.querySelector<HTMLSelectElement>('[data-role="top-machine-profile"]')!;
    const connectBtn = root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;

    // Simulate stale ebb-original selection from an earlier fallback.
    profileEl.value = 'ebb-original';
    profileEl.dispatchEvent(new Event('change'));

    connectBtn.click();
    await vi.waitFor(() => {
      expect(profileEl.value).toBe('eieiai-esp32-d1-r32');
    });

    // Disconnect and reconnect using auto mode: auto should be restored on disconnect.
    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Connect');
    });
    profileEl.value = 'auto';
    profileEl.dispatchEvent(new Event('change'));
    connectBtn.click();
    await vi.waitFor(() => {
      expect(profileEl.value).toBe('eieiai-esp32-d1-r32');
    });
    connectBtn.click();
    await vi.waitFor(() => {
      expect(profileEl.value).toBe('auto');
    });
  });

  it('detects unexpected USB disconnect, updates status pill to error, and resets Connect button', async () => {
    const root = document.createElement('div');
    let fireClientDisconnect: (() => void) | null = null;
    const closeTransport = vi.fn().mockResolvedValue(undefined);
    const mockClient = {
      stop: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue({ lines: [], ok: true }),
      configurePen: vi.fn().mockResolvedValue(undefined),
      onDisconnect: vi.fn((cb: () => void) => {
        fireClientDisconnect = cb;
        return () => {
          fireClientDisconnect = null;
        };
      }),
    } as unknown as EbbClient;

    createShell({
      target: root,
      connect: async () => ({
        result: {
          profileId: 'eggduino-legacy',
          identityLine: 'Eggduino-Firmware 1.0',
          baud: 9600,
          fallback: false,
        },
        client: mockClient,
        transport: { close: closeTransport },
        connectionKind: 'usb',
      }),
    });

    const connectBtn = root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;
    const statusPill = root.querySelector<HTMLElement>('[data-role="status-pill"]')!;
    const statusText = root.querySelector<HTMLElement>('[data-role="status-text"]')!;

    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Disconnect');
    });
    expect(fireClientDisconnect).not.toBeNull();

    // Simulate physical USB unplug
    fireClientDisconnect!();

    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Connect');
    });
    expect(statusPill.classList.contains('is-connected')).toBe(false);
    expect(statusPill.classList.contains('is-error')).toBe(true);
    expect(statusText.textContent).toBe('USB device disconnected');
    expect(closeTransport).toHaveBeenCalledTimes(1);
  });

  it('clears stale mid-plot disconnect error badge when reconnecting', async () => {
    const root = document.createElement('div');
    let fireClientDisconnect: (() => void) | null = null;
    let attempt = 0;

    const connect = vi.fn().mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          result: {
            profileId: 'eieiai',
            identityLine: 'EBBv13_and_above EiEiAi',
            baud: 9600,
            fallback: false,
          },
          client: {
            stop: vi.fn().mockResolvedValue(undefined),
            configurePen: vi.fn().mockResolvedValue(undefined),
            sendJson: vi.fn().mockResolvedValue({ ok: false }),
            send: vi.fn().mockImplementation(async (cmd: string) => {
              if (cmd === 'QM') {
                fireClientDisconnect?.();
                throw new Error('device disconnected before "QM" was answered');
              }
              return { lines: [], ok: true };
            }),
            onDisconnect: vi.fn((cb: () => void) => {
              fireClientDisconnect = cb;
              return () => {
                fireClientDisconnect = null;
              };
            }),
          } as unknown as EbbClient,
          transport: { close: vi.fn().mockResolvedValue(undefined) },
          connectionKind: 'usb' as const,
        };
      }
      return {
        result: {
          profileId: 'eieiai',
          identityLine: 'EBBv13_and_above EiEiAi',
          baud: 9600,
          fallback: false,
        },
        client: {
          stop: vi.fn().mockResolvedValue(undefined),
          configurePen: vi.fn().mockResolvedValue(undefined),
          sendJson: vi.fn().mockResolvedValue({ ok: false }),
          send: vi.fn().mockResolvedValue({ lines: [], ok: true }),
          onDisconnect: vi.fn(() => () => {}),
        } as unknown as EbbClient,
        transport: { close: vi.fn().mockResolvedValue(undefined) },
        connectionKind: 'usb' as const,
      };
    });

    createShell({ target: root, connect });

    const connectBtn = root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;
    const plotStartBtn = root.querySelector<HTMLButtonElement>('[data-role="plot-start"]')!;
    const storageBadge = root.querySelector<HTMLElement>('[data-role="device-storage-badge"]')!;
    const stampSelect = root.querySelector<HTMLSelectElement>('[data-role="stamp-select"]')!;
    stampSelect.value = 'circle';
    stampSelect.dispatchEvent(new Event('change'));

    // 1. Connect and start plotting
    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Disconnect');
      expect(plotStartBtn.disabled).toBe(false);
    });

    plotStartBtn.click();

    // 2. Plot triggers QM disconnect -> shell disconnects
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Connect');
    });

    // 3. Reconnect -> stale "Error: device disconnected before \"QM\" was answered" must be cleared
    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Disconnect');
    });

    expect(storageBadge.textContent).not.toContain('device disconnected');
    expect(storageBadge.style.display).toBe('none');
  });

  it('syncs motor2 invertDirection checkbox from config.get across disconnect and reconnect', async () => {
    const root = document.createElement('div');
    const sendJson = vi.fn().mockImplementation(async (req: { cmd: string }) => {
      if (req.cmd === 'hello') {
        return {
          ok: true,
          cmd: 'hello',
          protocol: 1,
          firmware: 'eieiai-0.1.0',
          board: 'megapi',
          mcu: 'atmega2560',
          capabilities: ['json', 'lookahead', 'eeprom'],
        };
      }
      if (req.cmd === 'config.get') {
        return {
          ok: true,
          cmd: 'config.get',
          configSource: 'stored',
          config: {
            eggAxis: 'motor1',
            motor1: {
              stepsPerRev: 200,
              microstepping: 16,
              invertDirection: false,
              pins: { step: 'D12', dir: 'D11', enable: 'D35' },
            },
            motor2: {
              stepsPerRev: 200,
              microstepping: 16,
              invertDirection: true,
              pins: { step: 'D8', dir: 'D7', enable: 'D36' },
            },
            servo: {
              upPosition: 16000,
              downPosition: 20000,
              invertDirection: false,
              raiseDelayMs: 250,
              lowerDelayMs: 250,
              pin: 'A6',
            },
            motion: { maxSpeedSps: 2000, maxAccelSps2: 8000, junctionDeviation: 50 },
            safety: { idleTimeoutMs: 10000 },
          },
        };
      }
      return { ok: true, cmd: req.cmd };
    });

    const connect = vi.fn().mockImplementation(async () => ({
      result: {
        profileId: 'eieiai',
        identityLine: 'EBBv13_and_above EiEiAi',
        baud: 9600,
        fallback: false,
      },
      client: {
        send: vi.fn().mockResolvedValue({ lines: [], ok: true }),
        sendJson,
        stop: vi.fn().mockResolvedValue(undefined),
        configurePen: vi.fn().mockResolvedValue(undefined),
        onDisconnect: vi.fn(() => () => {}),
      } as unknown as EbbClient,
      transport: { close: vi.fn().mockResolvedValue(undefined) },
      connectionKind: 'usb' as const,
    }));

    createShell({ target: root, connect });
    const connectBtn = root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;

    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Disconnect');
    });

    // Switch to Settings and check Motor 2 Invert Direction checkbox
    root.querySelector<HTMLButtonElement>('[data-tab="settings"]')!.click();
    const invertBoxes = root.querySelectorAll<HTMLInputElement>('[data-role="invert"]');
    expect(invertBoxes.length).toBe(2);
    expect(invertBoxes[1].checked).toBe(true);

    // Disconnect and reconnect
    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Connect');
    });
    connectBtn.click();
    await vi.waitFor(() => {
      expect(connectBtn.textContent).toBe('Disconnect');
    });

    expect(invertBoxes[1].checked).toBe(true);
  });

  it('syncs motor2 invertDirection checkbox through a real EbbClient + MockTransport with 517-byte MegaPi config.get', async () => {
    const root = document.createElement('div');
    const helloLine =
      '{"ok":true,"cmd":"hello","protocol":1,"firmware":"eieiai-0.1.0","board":"megapi","mcu":"atmega2560","wifi":false,"capabilities":["json","lookahead","eeprom","baud-115200"]}\r\n';
    const configLine =
      '{"ok":true,"cmd":"config.get","configSource":"stored","config":{"eggAxis":"motor1","motor1":{"stepsPerRev":200,"microstepping":16,"invertDirection":false,"pins":{"step":"D12","dir":"D11","enable":"D35"}},"motor2":{"stepsPerRev":200,"microstepping":16,"invertDirection":true,"pins":{"step":"D8","dir":"D7","enable":"D36"}},"servo":{"upPosition":16000,"downPosition":20000,"invertDirection":false,"raiseDelayMs":250,"lowerDelayMs":250,"pin":"A6"},"motion":{"maxSpeedSps":2000,"maxAccelSps2":8000,"junctionDeviation":50},"safety":{"idleTimeoutMs":10000}}}\r\n';
    const statusLine =
      '{"ok":true,"cmd":"status","state":"IDLE","eggSteps":0,"armSteps":0,"queueDepth":0,"queueCap":16,"penDown":false,"motorsEnabled":false,"lastError":null}\r\n';

    const connect = vi.fn().mockImplementation(async () => {
      const transport = new MockTransport([
        { expect: '{"cmd":"hello"}\n', response: helloLine },
        { expect: '{"cmd":"config.get"}\n', response: configLine },
        { expect: '{"cmd":"status"}\n', response: statusLine },
      ]);
      await transport.open({ baud: 9600 });
      const client = new EbbClient({
        transport,
        profile: PROFILES.eieiai,
        framing: new ResponseFramer({ profile: 'eieiai', idleMs: 50 }),
      });
      return {
        result: {
          profileId: 'eieiai' as const,
          identityLine: 'EBBv13_and_above Protocol emulated by eieiai V0.1',
          baud: 9600,
          fallback: false,
        },
        client,
        transport,
        connectionKind: 'usb' as const,
      };
    });

    createShell({ target: root, connect });
    const connectBtn = root.querySelector<HTMLButtonElement>('[data-role="top-connect"]')!;
    const statusText = root.querySelector<HTMLElement>('[data-role="status-text"]')!;

    connectBtn.click();
    await vi.waitFor(() => {
      expect(statusText.textContent).toContain('IDLE');
    });

    root.querySelector<HTMLButtonElement>('[data-tab="settings"]')!.click();
    const invertBoxes = root.querySelectorAll<HTMLInputElement>('[data-role="invert"]');
    expect(invertBoxes[1].checked).toBe(true);
  });
});
