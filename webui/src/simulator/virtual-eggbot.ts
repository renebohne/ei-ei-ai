/**
 * Kinematic Virtual Eggbot Simulator: executes ProcessedJob commands
 * with adjustable speed, timeline seeking, and physical pen-tip ink segments.
 */

import {
  surfaceRadiusAtLatitude,
  type ObjectDimensions,
} from '../geometry/egg-surface.js';
import type { PenProfile } from '../pens/pens.js';
import type { KinematicCommand, ProcessedJob } from '../processing/pipeline.js';

export interface InkSegment {
  fromLonDeg: number;
  fromLatDeg: number;
  toLonDeg: number;
  toLatDeg: number;
  color: string;
  tipWidthMm: number;
}

export interface TipContactResult {
  inContact: boolean;
  surfaceRadiusMm: number;
  tipRadiusMm: number;
  deflectionMm: number;
  effectiveWidthMm: number;
}

export function computeTipContact(
  dims: ObjectDimensions,
  latDeg: number,
  penDown: boolean,
  baseTipWidthMm: number,
  penDownRestRadiusMm?: number,
): TipContactResult {
  const surfaceRadiusMm = surfaceRadiusAtLatitude(dims, latDeg);
  const restR = penDownRestRadiusMm ?? Math.max(2, dims.equatorDiameterMm * 0.16);
  if (!penDown) {
    return {
      inContact: false,
      surfaceRadiusMm,
      tipRadiusMm: surfaceRadiusMm + 5.5,
      deflectionMm: 0,
      effectiveWidthMm: 0,
    };
  }
  const deflectionMm = surfaceRadiusMm - restR;
  if (deflectionMm < 0) {
    // Egg surface is thinner than the pen-down mechanical stop -> lost contact!
    return {
      inContact: false,
      surfaceRadiusMm,
      tipRadiusMm: restR,
      deflectionMm: 0,
      effectiveWidthMm: 0,
    };
  }
  // Spring compression widens the nib contact patch, and surface slope tilts the contact ellipse
  const slopeEps = 0.5;
  const rPlus = surfaceRadiusAtLatitude(dims, latDeg + slopeEps);
  const rMinus = surfaceRadiusAtLatitude(dims, latDeg - slopeEps);
  const dx = Math.max(0.01, (dims.heightMm / 2) * (Math.PI / 180) * (2 * slopeEps));
  const cosSlope = 1 / Math.hypot(1, (rPlus - rMinus) / dx);
  const pressureFactor = 1 + Math.min(0.85, (deflectionMm / 15) * 0.65);
  return {
    inContact: true,
    surfaceRadiusMm,
    tipRadiusMm: surfaceRadiusMm,
    deflectionMm,
    effectiveWidthMm: (baseTipWidthMm * pressureFactor) / Math.max(0.55, cosSlope),
  };
}

export interface SimulatorState {
  simTimeMs: number;
  totalDurationMs: number;
  progress: number;
  penDown: boolean;
  currentLonDeg: number;
  currentLatDeg: number;
  activePen: PenProfile | null;
  drawnSegments: InkSegment[];
  finished: boolean;
}

interface TimelineEntry {
  startMs: number;
  endMs: number;
  cmd: KinematicCommand;
}

export class VirtualEggbotSimulator {
  private readonly timeline: TimelineEntry[] = [];
  private readonly totalDurationMs: number;
  private readonly dims: ObjectDimensions | null;
  private speed = 1;
  private simTimeMs = 0;

  constructor(job: ProcessedJob, dims?: ObjectDimensions) {
    this.dims = dims ?? null;
    let t = 0;
    for (const cmd of job.commands) {
      const dur = cmd.kind === 'pen' ? cmd.delayMs : cmd.durationMs;
      this.timeline.push({ startMs: t, endMs: t + dur, cmd });
      t += dur;
    }
    this.totalDurationMs = t;
  }

  setSpeed(multiplier: number): void {
    this.speed = Math.max(0.1, Math.min(100, multiplier));
  }

  getSpeed(): number {
    return this.speed;
  }

  reset(): void {
    this.simTimeMs = 0;
  }

  seek(fraction: number): void {
    const f = Math.max(0, Math.min(1, fraction));
    this.simTimeMs = f * this.totalDurationMs;
  }

  step(realDeltaMs: number): void {
    if (realDeltaMs <= 0) return;
    this.simTimeMs = Math.min(
      this.totalDurationMs,
      this.simTimeMs + realDeltaMs * this.speed,
    );
  }

  getState(): SimulatorState {
    let penDown = false;
    let currentLonDeg = 0;
    let currentLatDeg = 0;
    let activePen: PenProfile | null = null;
    const drawnSegments: InkSegment[] = [];

    for (const entry of this.timeline) {
      if (this.simTimeMs < entry.startMs) break;
      const { cmd } = entry;
      activePen = cmd.pen;

      if (cmd.kind === 'pen') {
        if (this.simTimeMs >= entry.endMs) {
          penDown = cmd.down;
        }
        continue;
      }

      const dur = Math.max(1, entry.endMs - entry.startMs);
      const frac = Math.min(1, Math.max(0, (this.simTimeMs - entry.startMs) / dur));
      const lon = cmd.fromLonDeg + (cmd.toLonDeg - cmd.fromLonDeg) * frac;
      const lat = cmd.fromLatDeg + (cmd.toLatDeg - cmd.fromLatDeg) * frac;
      currentLonDeg = lon;
      currentLatDeg = lat;

      if (cmd.penDown && frac > 0) {
        if (!this.dims) {
          drawnSegments.push({
            fromLonDeg: cmd.fromLonDeg,
            fromLatDeg: cmd.fromLatDeg,
            toLonDeg: lon,
            toLatDeg: lat,
            color: cmd.pen.color,
            tipWidthMm: cmd.pen.tipWidthMm,
          });
        } else {
          // Sample physical nib-to-surface contact along the move
          const spanDeg = Math.hypot(lon - cmd.fromLonDeg, lat - cmd.fromLatDeg);
          const steps = Math.max(1, Math.min(16, Math.ceil(spanDeg / 1.5)));
          for (let s = 0; s < steps; s++) {
            const t0 = s / steps;
            const t1 = (s + 1) / steps;
            const lon0 = cmd.fromLonDeg + (lon - cmd.fromLonDeg) * t0;
            const lat0 = cmd.fromLatDeg + (lat - cmd.fromLatDeg) * t0;
            const lon1 = cmd.fromLonDeg + (lon - cmd.fromLonDeg) * t1;
            const lat1 = cmd.fromLatDeg + (lat - cmd.fromLatDeg) * t1;
            const contact = computeTipContact(
              this.dims,
              (lat0 + lat1) / 2,
              true,
              cmd.pen.tipWidthMm,
            );
            if (contact.inContact && contact.effectiveWidthMm > 0) {
              drawnSegments.push({
                fromLonDeg: lon0,
                fromLatDeg: lat0,
                toLonDeg: lon1,
                toLatDeg: lat1,
                color: cmd.pen.color,
                tipWidthMm: contact.effectiveWidthMm,
              });
            }
          }
        }
      }
    }

    return {
      simTimeMs: this.simTimeMs,
      totalDurationMs: this.totalDurationMs,
      progress:
        this.totalDurationMs > 0
          ? Math.min(1, this.simTimeMs / this.totalDurationMs)
          : 1,
      penDown,
      currentLonDeg,
      currentLatDeg,
      activePen,
      drawnSegments,
      finished: this.simTimeMs >= this.totalDurationMs,
    };
  }
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}
