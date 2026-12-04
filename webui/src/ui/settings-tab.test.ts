// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { createSettingsTab } from './settings-tab.js';
import {
  createDefaultMachineSettings,
  type MachineSettings,
} from '../profiles/machine-settings.js';
import type { EbbClient } from '../ebb/client.js';

describe('createSettingsTab', () => {
  it('updates microstepping and direction invert and reflects microsteps/rev', () => {
    let settings: MachineSettings = createDefaultMachineSettings('eggduino-legacy');
    const tab = createSettingsTab({
      getSettings: () => settings,
      onSettingsChange: (next) => {
        settings = next;
      },
      getSession: () => null,
      onConnectClick: vi.fn(),
      onDisconnectClick: vi.fn(),
    });

    const microstepSelect = tab.element.querySelector<HTMLSelectElement>('[data-role="microstep"]')!;
    microstepSelect.value = '8';
    microstepSelect.dispatchEvent(new Event('change'));

    expect(settings.motor1.microstepping).toBe(8);
    expect(tab.element.textContent).toContain('1600 / rev');

    const invertCheckbox = tab.element.querySelector<HTMLInputElement>('[data-role="invert"]')!;
    invertCheckbox.checked = true;
    invertCheckbox.dispatchEvent(new Event('change'));
    expect(settings.motor1.invertDirection).toBe(true);
  });

  it('sends EBB SM and SP commands when jogging and testing pen on a connected device', async () => {
    let settings: MachineSettings = createDefaultMachineSettings('ebb3');
    const send = vi.fn().mockResolvedValue({ lines: [], ok: true });
    const configurePen = vi.fn().mockResolvedValue(undefined);
    const mockClient = { send, configurePen } as unknown as EbbClient;

    const tab = createSettingsTab({
      getSettings: () => settings,
      onSettingsChange: (next) => {
        settings = next;
      },
      getSession: () => ({
        result: { profileId: 'ebb3', identityLine: 'EB Firmware Version 2.6.0', baud: 9600, fallback: false },
        client: mockClient,
      }),
      onConnectClick: vi.fn(),
      onDisconnectClick: vi.fn(),
    });

    const eggPos = tab.element.querySelector<HTMLButtonElement>('[data-role="egg-pos"]')!;
    eggPos.click();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith(expect.stringMatching(/^SM,\d+,-?\d+,0$/));
    });

    // Swap axis wiring so M2 = Egg Rotation, M1 = Pen Arm
    const axisSelect = tab.element.querySelector<HTMLSelectElement>('[data-role="axis-wiring"]')!;
    axisSelect.value = 'motor2';
    axisSelect.dispatchEvent(new Event('change'));
    expect(settings.eggAxis).toBe('motor2');

    send.mockClear();
    eggPos.click();
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith(expect.stringMatching(/^SM,\d+,0,-?\d+$/));
    });

    const testDown = tab.element.querySelector<HTMLButtonElement>('[data-role="test-down"]')!;
    testDown.click();
    await vi.waitFor(() => {
      expect(configurePen).toHaveBeenCalledWith(18000, 14000);
      expect(send).toHaveBeenCalledWith('SP,0,150');
    });
  });

  it('shows Wi-Fi & Hostname block only when target supports Wi-Fi and never exposes passwords', async () => {
    const settings = createDefaultMachineSettings('eieiai');
    let supported = false;
    const onSaveWifi = vi.fn().mockResolvedValue(undefined);
    const tab = createSettingsTab({
      getSettings: () => settings,
      onSettingsChange: vi.fn(),
      getSession: () => null,
      getWifiInfo: () => ({
        supported,
        config: supported
          ? {
              hostname: 'eggbot-1',
              apSsid: 'eggbot-ap',
              apHasPassword: true,
              ssid: 'HomeNet',
              hasPassword: true,
            }
          : null,
      }),
      onSaveWifi,
    });

    const wifiCard = tab.element.querySelector<HTMLElement>('[data-role="wifi-card"]')!;
    expect(wifiCard.style.display).toBe('none');

    supported = true;
    tab.syncSettingsUI();
    expect(wifiCard.style.display).toBe('');
    expect(
      tab.element.querySelector<HTMLInputElement>('[data-role="wifi-hostname"]')!.value,
    ).toBe('eggbot-1');
    expect(
      tab.element.querySelector<HTMLInputElement>('[data-role="wifi-pass"]')!.value,
    ).toBe('');
    expect(
      tab.element.querySelector<HTMLInputElement>('[data-role="wifi-pass"]')!.placeholder,
    ).toContain('unchanged');

    // Polling refreshConnectionState() must not clear in-progress SSID/password edits
    const ssidEl = tab.element.querySelector<HTMLInputElement>('[data-role="wifi-ssid"]')!;
    const passEl = tab.element.querySelector<HTMLInputElement>('[data-role="wifi-pass"]')!;
    ssidEl.value = 'MyEditedSsid';
    passEl.value = 'typing-pass';
    tab.refreshConnectionState();
    expect(ssidEl.value).toBe('MyEditedSsid');
    expect(passEl.value).toBe('typing-pass');
    ssidEl.value = 'HomeNet';
    passEl.value = '';

    tab.element.querySelector<HTMLInputElement>('[data-role="wifi-hostname"]')!.value = 'eggbot-2';
    tab.element.querySelector<HTMLInputElement>('[data-role="wifi-enabled"]')!.checked = false;
    tab.element.querySelector<HTMLButtonElement>('[data-role="wifi-save-btn"]')!.click();
    await vi.waitFor(() => {
      expect(onSaveWifi).toHaveBeenCalledWith({
        enabled: false,
        hostname: 'eggbot-2',
        apSsid: 'eggbot-ap',
        ssid: 'HomeNet',
      });
    });

    tab.syncFromDeviceStatus({
      motorsEnabled: false,
      penDown: false,
      eggSteps: 0,
      armSteps: 0,
      wifiMode: 'sta',
      ip: '192.168.178.42',
    });
    expect(
      tab.element.querySelector<HTMLElement>('[data-role="wifi-live-ip"]')!.textContent,
    ).toContain('192.168.178.42');
  });
});
