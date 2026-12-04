/**
 * Physical pen profiles and SVG color -> pen assignment.
 */

export type PenFillMode = 'none' | 'hatch' | 'cross-hatch' | 'concentric';

export interface PenProfile {
  id: string;
  name: string;
  color: string;
  /** Physical nib / tip diameter in mm (drives hatch spacing and simulator ink width). */
  tipWidthMm: number;
  /** Target surface drawing speed in mm/s. */
  drawSpeedMmPerSec: number;
  /** Per-pen draw speed multiplier in % (25..200, default 100). */
  speedPct?: number;
  /** Per-pen servo draw-depth offset in EBB units (-2000..+2000, default 0). */
  servoDownOffset?: number;
  /** Extra dwell after pen-down in ms for ink flow. */
  penDownDwellMs: number;
  /** Default solid-fill algorithm suited to this nib. */
  fillMode: PenFillMode;
  hatchAngleDeg: number;
  overlapRatio: number;
}

export interface PenAssignmentConfig {
  singlePenMode: boolean;
  singlePenId: string;
  colorMap: Record<string, string>;
}

export function createDefaultPens(): PenProfile[] {
  return [
    {
      id: 'pen-black-04',
      name: 'Fineliner 0.4 mm (Black)',
      color: '#111827',
      tipWidthMm: 0.4,
      drawSpeedMmPerSec: 25,
      speedPct: 100,
      servoDownOffset: 0,
      penDownDwellMs: 40,
      fillMode: 'cross-hatch',
      hatchAngleDeg: 45,
      overlapRatio: 0.2,
    },
    {
      id: 'pen-red-05',
      name: 'Marker 0.5 mm (Red)',
      color: '#ef4444',
      tipWidthMm: 0.5,
      drawSpeedMmPerSec: 22,
      speedPct: 100,
      servoDownOffset: 0,
      penDownDwellMs: 50,
      fillMode: 'hatch',
      hatchAngleDeg: 45,
      overlapRatio: 0.2,
    },
    {
      id: 'pen-blue-08',
      name: 'Brush 0.8 mm (Blue)',
      color: '#3b82f6',
      tipWidthMm: 0.8,
      drawSpeedMmPerSec: 18,
      speedPct: 100,
      servoDownOffset: 0,
      penDownDwellMs: 60,
      fillMode: 'concentric',
      hatchAngleDeg: 45,
      overlapRatio: 0.15,
    },
    {
      id: 'pen-gold-10',
      name: 'Metallic 1.0 mm (Gold)',
      color: '#f59e0b',
      tipWidthMm: 1.0,
      drawSpeedMmPerSec: 15,
      speedPct: 100,
      servoDownOffset: 0,
      penDownDwellMs: 80,
      fillMode: 'concentric',
      hatchAngleDeg: 45,
      overlapRatio: 0.1,
    },
  ];
}

export function normalizeHexColor(raw?: string): string {
  if (!raw || raw === 'none') return '#111827';
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return trimmed;
}

export function extractSvgColors(items: ReadonlyArray<{ color?: string }>): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.color || item.color === 'none') continue;
    seen.add(normalizeHexColor(item.color));
  }
  return Array.from(seen);
}

export function resolvePenAssignments(
  colors: readonly string[],
  pens: readonly PenProfile[],
  config: PenAssignmentConfig,
): Record<string, PenProfile> {
  const fallback = pens[0];
  if (!fallback) {
    throw new Error('At least one pen profile is required');
  }
  const byId = new Map(pens.map((p) => [p.id, p]));
  const singlePen = byId.get(config.singlePenId) ?? fallback;

  const result: Record<string, PenProfile> = {};
  for (const rawColor of colors) {
    const norm = normalizeHexColor(rawColor);
    if (config.singlePenMode) {
      result[norm] = singlePen;
    } else {
      const assignedId = config.colorMap[norm];
      result[norm] = (assignedId ? byId.get(assignedId) : undefined) ?? singlePen;
    }
  }
  return result;
}
