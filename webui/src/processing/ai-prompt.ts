/**
 * Generates a tailored AI prompt containing the exact egg/ball dimensions,
 * machine safe-zone limits, pen tip widths, and SVG formatting constraints.
 */

import { computeSafeLatitudeBounds } from '../geometry/arm-kinematics.js';
import type { ObjectDimensions } from '../geometry/egg-surface.js';
import type { PenProfile } from '../pens/pens.js';
import {
  microstepsPerRev,
  resolveAxisMapping,
  type MachineSettings,
} from '../profiles/machine-settings.js';
import type { FillMode } from './pipeline.js';

export interface AiPromptInput {
  dims: ObjectDimensions;
  machine: MachineSettings;
  pens: readonly PenProfile[];
  singlePenMode: boolean;
  activePenId: string;
  fillMode: FillMode;
}

export function buildAiSvgPrompt(input: AiPromptInput): string {
  const { dims, machine, pens, singlePenMode, activePenId, fillMode } = input;
  const safe = computeSafeLatitudeBounds(dims, machine.geometry);
  const minLat = Math.max(dims.minLatDeg, safe.minLatDeg);
  const maxLat = Math.min(dims.maxLatDeg, safe.maxLatDeg);
  const circMm = Math.PI * dims.equatorDiameterMm;
  const arcMm = (dims.heightMm / 2) * (((maxLat - minLat) * Math.PI) / 180);

  const wMm = circMm.toFixed(1);
  const hMm = Math.max(10, arcMm).toFixed(1);
  const mapping = resolveAxisMapping(machine);
  const activePen = pens.find((p) => p.id === activePenId) ?? pens[0];

  const penLines = singlePenMode
    ? `- Single pen mode: "${activePen.name}" (${activePen.color}), tip width ${activePen.tipWidthMm} mm.`
    : pens
        .map(
          (p) =>
            `- ${p.name}: color ${p.color}, tip width ${p.tipWidthMm} mm`,
        )
        .join('\n');

  const mountNote = dims.flip180
    ? 'Flipped 180° (pointed end clamped in left motor chuck)'
    : 'Standard (rounded end in left motor chuck, pointed end on right)';

  return [
    `Create a clean, plot-ready SVG file for an EggBot / EggDuino pen plotter.`,
    ``,
    `## Target Object & Canvas Dimensions`,
    `- Object type: ${dims.preset} (height ${dims.heightMm} mm, equator diameter ${dims.equatorDiameterMm} mm, asymmetry ${dims.asymmetry})`,
    `- Mounting orientation: ${mountNote}`,
    `- Safe drawable latitude range: ${minLat.toFixed(1)}° to ${maxLat.toFixed(1)}° (avoids ${machine.geometry.chuckDiameterMm} mm chuck & ${machine.geometry.tailstockDiameterMm} mm tailstock cups)`,
    `- Exact SVG canvas: width="${wMm}mm" height="${hMm}mm" viewBox="0 0 ${wMm} ${hMm}"`,
    `  (X = 0..${wMm} wraps 360° around the egg; Y = 0..${hMm} spans the safe latitude band)`,
    ``,
    `## Machine & Pen Constraints`,
    `- Chassis: ${machine.geometry.preset} (arm length ${machine.geometry.armLengthMm} mm, pivot height ${machine.geometry.pivotHeightMm} mm)`,
    `- Stepper resolution: Egg axis ${microstepsPerRev(mapping.eggMotor)} steps/rev, Pen arm ${microstepsPerRev(mapping.armMotor)} steps/rev`,
    `- Solid fill mode in plotter: ${fillMode}`,
    `- Available pens:`,
    penLines,
    ``,
    `## Strict SVG Rules`,
    `- Output ONLY valid standalone SVG XML (<svg xmlns="http://www.w3.org/2000/svg" ...>).`,
    `- Use clean vector geometry (<path>, <circle>, <rect>, <polygon>, <polyline>, <line>).`,
    `- NO raster <image>, NO CSS <style> classes, NO gradients, filters, shadows, masks, or clip-paths.`,
    `- Keep minimum line spacing and detail >= ${activePen.tipWidthMm} mm so strokes do not bleed together.`,
    `- Keep important motifs away from the top/bottom 10% margin and align wrap-around patterns at X = 0 and X = ${wMm} for a seamless 360° join.`,
    ``,
    `## Design Request (Edit below)`,
    `[Describe your desired pattern, motif, or text here — e.g., geometric Easter band with stars and waves]`,
  ].join('\n');
}
