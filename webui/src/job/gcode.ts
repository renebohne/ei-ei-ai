/**
 * Converts a ProcessedJob into standard Grbl / FluidNC / grblHAL G-code.
 * Coordinate convention: 1 G-code unit = 1 degree (X = Egg rotation°, Y = Arm latitude°),
 * so $100 / $101 = stepsPerRev / 360.
 */

import type { ProcessedJob } from '../processing/pipeline.js';
import type { GcodePenMode } from '../profiles/machine-settings.js';

export interface GcodeOptions {
  penMode?: GcodePenMode;
  penUpServo?: number;
  penDownServo?: number;
  customPenUpCmd?: string;
  customPenDownCmd?: string;
  feedRateDegPerMin?: number;
  includeComments?: boolean;
}

export function buildExportFilename(
  sourceLabel: string,
  ext: 'gcode' | 'ebb',
  now: Date = new Date(),
): string {
  const base = sourceLabel.split('/').pop() ?? sourceLabel;
  const withoutExt = base.replace(/\.[^.]+$/, '');
  const slug =
    withoutExt
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'design';
  const pad = (n: number) => String(n).padStart(2, '0');
  const ts =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `eieiai_${slug}_${ts}.${ext}`;
}

export function ebbServoToGrblS(ebbPos: number): number {
  return Math.max(0, Math.min(255, Math.round((ebbPos - 6000) / 133.3)));
}

function penCommandLine(
  down: boolean,
  mode: GcodePenMode,
  penUpVal: number,
  penDownVal: number,
  feed: number,
  customUp = 'M5',
  customDown = 'M3 S255',
): string {
  if (mode === 'custom') {
    const raw = (down ? customDown : customUp).trim();
    return raw || (down ? 'M3 S255' : 'M5');
  }
  if (mode === 'z-axis') {
    return down
      ? `G1 Z${penDownVal} F${feed}`
      : `G0 Z${penUpVal}`;
  }
  if (mode === 'spindle-on-off') {
    return down ? `M3 S${penDownVal}` : 'M5';
  }
  return `M3 S${down ? penDownVal : penUpVal}`;
}

export function jobToGcode(job: ProcessedJob, options: GcodeOptions = {}): string {
  const penMode = options.penMode ?? 'servo-s';
  const penUp = options.penUpServo ?? (penMode === 'z-axis' ? 5 : 180);
  const penDown = options.penDownServo ?? (penMode === 'z-axis' ? 0 : 140);
  const customUp = options.customPenUpCmd ?? 'M5';
  const customDown = options.customPenDownCmd ?? 'M3 S255';
  const feed = Math.max(60, Math.round(options.feedRateDegPerMin ?? 1800));
  const comments = options.includeComments ?? true;

  const lines: string[] = [];
  if (comments) {
    lines.push('; Ei-Ei-Ai EggBot G-Code (X = Egg deg, Y = Arm deg)');
  }
  lines.push('G21');
  lines.push('G90');
  lines.push(penCommandLine(false, penMode, penUp, penDown, feed, customUp, customDown));

  let lastPenId: string | null = null;
  let feedSet = false;
  let curPenDown = false;

  for (const cmd of job.commands) {
    if (cmd.kind === 'pen') {
      if (cmd.down && lastPenId !== null && lastPenId !== cmd.pen.id) {
        if (comments) lines.push(`(Swap pen: ${cmd.pen.name})`);
        lines.push('M0');
      }
      lastPenId = cmd.pen.id;
      curPenDown = cmd.down;
      lines.push(penCommandLine(cmd.down, penMode, penUp, penDown, feed, customUp, customDown));
      if (cmd.delayMs > 0) {
        lines.push(`G4 P${(cmd.delayMs / 1000).toFixed(3)}`);
      }
      continue;
    }

    const x = cmd.toLonDeg.toFixed(3);
    const y = cmd.toLatDeg.toFixed(3);
    if (cmd.penDown) {
      if (!feedSet) {
        lines.push(`G1 X${x} Y${y} F${feed}`);
        feedSet = true;
      } else {
        lines.push(`G1 X${x} Y${y}`);
      }
    } else {
      lines.push(`G0 X${x} Y${y}`);
    }
  }

  if (curPenDown) {
    lines.push(penCommandLine(false, penMode, penUp, penDown, feed, customUp, customDown));
  }
  lines.push('G0 X0.000 Y0.000');
  lines.push('M5');
  return lines.join('\n');
}
