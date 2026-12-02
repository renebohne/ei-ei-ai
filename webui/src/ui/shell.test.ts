// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { createShell } from './shell.js';
import type { EbbClient } from '../ebb/client.js';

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
  });
});
