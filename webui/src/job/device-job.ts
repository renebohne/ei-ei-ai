import type { EbbClient } from '../ebb/client.js';

export interface DeviceJobUploadProgress {
  bytesSent: number;
  totalBytes: number;
}

const MAX_CHUNK_CHARS = 450;

/**
 * Upload an EBB job file to an `eieiai` device that advertises `"job-storage"`.
 * Chunks stay small enough to fit well within the firmware's 640-byte JSON line limit.
 */
export async function uploadEbbJobToDevice(
  client: Pick<EbbClient, 'sendJson'>,
  name: string,
  ebbText: string,
  onProgress?: (p: DeviceJobUploadProgress) => void,
): Promise<number> {
  if (typeof client.sendJson !== 'function') {
    throw new Error('Device does not support JSON job upload');
  }
  const totalBytes = ebbText.length;
  const beginRes = await client.sendJson({ cmd: 'job.begin', name, size: totalBytes });
  if (!beginRes.ok) {
    throw new Error(`job.begin failed: ${beginRes.error}`);
  }

  let offset = 0;
  while (offset < totalBytes) {
    const chunk = ebbText.slice(offset, offset + MAX_CHUNK_CHARS);
    const chunkRes = await client.sendJson({ cmd: 'job.chunk', data: chunk });
    if (!chunkRes.ok) {
      throw new Error(`job.chunk failed: ${chunkRes.error}`);
    }
    offset += chunk.length;
    onProgress?.({ bytesSent: offset, totalBytes });
  }

  const endRes = await client.sendJson({ cmd: 'job.end' });
  if (!endRes.ok) {
    throw new Error(`job.end failed: ${endRes.error}`);
  }
  return endRes.cmd === 'job.end' && typeof endRes.size === 'number' ? endRes.size : totalBytes;
}

export function formatStorageBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${bytes} B`;
}
