import { describe, expect, it, vi } from 'vitest';
import { formatStorageBytes, uploadEbbJobToDevice } from './device-job.js';

describe('uploadEbbJobToDevice', () => {
  it('uploads an EBB job in bounded chunks and reports progress', async () => {
    const calls: Array<{ cmd: string; [k: string]: unknown }> = [];
    const sendJson = vi.fn().mockImplementation(async (req) => {
      calls.push(req);
      if (req.cmd === 'job.end') {
        return { ok: true, cmd: 'job.end', size: 600 };
      }
      if (req.cmd === 'job.chunk') {
        return { ok: true, cmd: 'job.chunk', bytesWritten: req.data.length };
      }
      return { ok: true, cmd: req.cmd };
    });

    const ebb = 'SM,100,10,0\n'.repeat(50); // 600 bytes
    const progress: number[] = [];
    const size = await uploadEbbJobToDevice(
      { sendJson },
      'egg.ebb',
      ebb,
      (p) => progress.push(p.bytesSent),
    );

    expect(size).toBe(600);
    expect(calls[0]).toEqual({ cmd: 'job.begin', name: 'egg.ebb', size: 600 });
    expect(calls.filter((c) => c.cmd === 'job.chunk').length).toBe(2);
    expect(calls.at(-1)).toEqual({ cmd: 'job.end' });
    expect(progress.at(-1)).toBe(600);
  });

  it('formats storage sizes cleanly', () => {
    expect(formatStorageBytes(512)).toBe('512 B');
    expect(formatStorageBytes(20480)).toBe('20 kB');
    expect(formatStorageBytes(1500000)).toBe('1.43 MB');
    expect(formatStorageBytes(undefined)).toBe('—');
  });
});
