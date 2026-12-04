// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EbbClient } from '../ebb/client.js';

const renderSimulationSpy = vi.fn();

vi.mock('../preview3d/egg-viewer.js', () => ({
  createEggViewer3D: () => ({
    setDimensions: vi.fn(),
    renderProjection: vi.fn(),
    renderSimulation: renderSimulationSpy,
    captureSnapshotDataUrl: vi.fn(() => ''),
    captureTextureDataUrl: vi.fn(() => ''),
    resize: vi.fn(),
    dispose: vi.fn(),
  }),
}));

import { createMainTab, type DeviceJobInfo } from './main-tab.js';
import { createDefaultMachineSettings } from '../profiles/machine-settings.js';

describe('main-tab Upload+Run abort', () => {
  beforeEach(() => {
    renderSimulationSpy.mockClear();
    (globalThis as Record<string, unknown>).WebGLRenderingContext = function () {};
  });

  it('parks 3D simulator at (0, 0, penUp) and resets progress to 0% on Upload+Run abort', async () => {
    let devJob: DeviceJobInfo = {
      supported: true,
      storageFreeBytes: 1000000,
      storageTotalBytes: 1400000,
      jobState: 'idle',
      jobBytesDone: 0,
      jobBytesTotal: 0,
    };

    const sendJson = vi.fn().mockImplementation(async (req: { cmd: string }) => {
      if (req.cmd === 'job.start') {
        devJob = { ...devJob, jobState: 'running', jobBytesDone: 50, jobBytesTotal: 100 };
      } else if (req.cmd === 'job.abort') {
        devJob = { ...devJob, jobState: 'idle', jobBytesDone: 50, jobBytesTotal: 100 };
      }
      return { ok: true, cmd: req.cmd };
    });

    const send = vi.fn().mockImplementation(async (cmd: string) => {
      if (cmd === 'QS') return { lines: ['40,-20'], ok: true };
      return { lines: [], ok: true };
    });

    const tab = createMainTab({
      getSettings: () => createDefaultMachineSettings('eieiai'),
      getSession: () => ({
        result: { profileId: 'eieiai', identityLine: 'eieiai', baud: 9600, fallback: false },
        client: { send, sendJson } as unknown as EbbClient,
      }),
      getDeviceJobInfo: () => devJob,
    });

    // Add a text layer so processedJob is non-empty
    tab.element.querySelector<HTMLButtonElement>('[data-role="add-text"]')!.click();
    tab.element.querySelector<HTMLInputElement>('[data-role="text-val"]')!.value = 'HI';
    tab.element.querySelector<HTMLButtonElement>('[data-role="text-apply"]')!.click();

    // Start Upload+Run
    const uploadRunBtn = tab.element.querySelector<HTMLButtonElement>('[data-role="plot-upload-run"]')!;
    uploadRunBtn.click();

    await vi.waitFor(() => {
      expect(sendJson).toHaveBeenCalledWith({ cmd: 'job.start' });
    });

    // Simulate status poll advancing simulator to 50%
    tab.refreshConnectionState();
    await vi.waitFor(() => {
      expect(renderSimulationSpy).toHaveBeenCalled();
    });
    renderSimulationSpy.mockClear();

    // Click Abort
    const abortBtn = tab.element.querySelector<HTMLButtonElement>('[data-role="plot-abort"]')!;
    expect(abortBtn.disabled).toBe(false);
    abortBtn.click();

    await vi.waitFor(() => {
      expect(sendJson).toHaveBeenCalledWith({ cmd: 'job.abort' });
      expect(send).toHaveBeenCalledWith(expect.stringMatching(/^SM,\d+,-40,20$/));
    });

    // Simulator must be rendered at (0, 0, penDown=false) and badge at 0%
    expect(renderSimulationSpy).toHaveBeenCalled();
    const lastCall = renderSimulationSpy.mock.calls.at(-1)!;
    expect(lastCall[1]).toBe(0);
    expect(lastCall[2]).toBe(0);
    expect(lastCall[3]).toBe(false);
    expect(tab.element.querySelector('[data-role="sim-progress"]')?.textContent).toBe('0%');
  });
});
