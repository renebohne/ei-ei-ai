/**
 * Exports a ProcessedJob as a plain-text EBB command stream (.ebb)
 * suitable for offline inspection, replay, or serial streaming.
 */

import { scaleMoveDurationMs, type ProcessedJob } from '../processing/pipeline.js';

export interface EbbExportOptions {
  upPos: number;
  downPos: number;
  invertedPen: boolean;
  raiseDelayMs?: number;
  raiseRate?: number;
  lowerRate?: number;
  speedMultiplier?: number;
}

export function jobToEbb(job: ProcessedJob, options: EbbExportOptions): string {
  const {
    upPos,
    downPos,
    invertedPen,
    raiseDelayMs = 150,
    raiseRate = 0,
    lowerRate = 0,
    speedMultiplier = 1,
  } = options;

  const upWire = invertedPen ? 0 : 1;
  const downWire = invertedPen ? 1 : 0;

  const lines: string[] = [];
  lines.push(invertedPen ? `SC,5,${upPos}` : `SC,4,${upPos}`);
  lines.push(invertedPen ? `SC,4,${downPos}` : `SC,5,${downPos}`);
  if (raiseRate > 0) lines.push(`SC,11,${Math.round(raiseRate)}`);
  if (lowerRate > 0) lines.push(`SC,12,${Math.round(lowerRate)}`);
  lines.push('EM,1,1');
  lines.push(`SP,${upWire},${raiseDelayMs}`);

  const downReg = invertedPen ? 4 : 5;
  let activeDownPos = downPos;

  for (const cmd of job.commands) {
    if (cmd.kind === 'pen') {
      if (cmd.down) {
        const nextDownPos = Math.max(
          1000,
          Math.min(35000, Math.round(downPos + (cmd.pen.servoDownOffset ?? 0))),
        );
        if (nextDownPos !== activeDownPos) {
          lines.push(`SC,${downReg},${nextDownPos}`);
          activeDownPos = nextDownPos;
        }
      }
      lines.push(`SP,${cmd.down ? downWire : upWire},${cmd.delayMs}`);
    } else {
      const dur = scaleMoveDurationMs(cmd.durationMs, speedMultiplier);
      lines.push(`SM,${dur},${cmd.m1},${cmd.m2}`);
    }
  }

  lines.push(`SP,${upWire},${raiseDelayMs}`);
  return lines.join('\n');
}
