/**
 * Generates a tailored AI prompt containing the exact egg/ball dimensions,
 * machine safe-zone limits, pen tip widths, and SVG formatting constraints.
 */

import { computeSafeLatitudeBounds } from '../geometry/arm-kinematics.js';
import type { ObjectDimensions } from '../geometry/egg-surface.js';
import type { PenProfile } from '../pens/pens.js';
import type { MachineSettings } from '../profiles/machine-settings.js';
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

  const heightVal = Math.max(10, arcMm);
  const wMm = circMm.toFixed(1);
  const hMm = heightVal.toFixed(1);
  const aspectRatio = (circMm / heightVal).toFixed(2);
  const marginYMin = (heightVal * 0.1).toFixed(1);
  const marginYMax = (heightVal * 0.9).toFixed(1);
  const activePen = pens.find((p) => p.id === activePenId) ?? pens[0];
  const minTipWidth = singlePenMode
    ? activePen.tipWidthMm
    : Math.min(...pens.map((p) => p.tipWidthMm));

  const fillGuidance =
    fillMode === 'none'
      ? 'Use `fill="none"` on all shapes (plot outlines only).'
      : 'Prefer `fill="none"` line art; any closed `fill="..."` shapes will be automatically hatched by the plotter.';

  const colorSection = singlePenMode
    ? [
        `- Single-color line art: use ONLY \`${activePen.color}\` for all strokes.`,
        `- Set \`stroke-width="${activePen.tipWidthMm}"\` (${activePen.tipWidthMm} mm pen tip).`,
        `- ${fillGuidance}`,
      ].join('\n')
    : [
        `- Multi-color line art: use ONLY these exact hex colors (each color is plotted with a separate physical pen):`,
        ...pens.map(
          (p) => `  - \`${p.color}\` (${p.name}, \`stroke-width="${p.tipWidthMm}"\`)`,
        ),
        `- Group elements by color using \`<g id="...">\` if possible.`,
        `- ${fillGuidance}`,
      ].join('\n');

  const objectLabel = dims.preset === 'sphere' ? 'sphere / ball' : 'egg';

  return [
    `Create a clean, plot-ready vector SVG for a pen plotter that wraps horizontally around an ${objectLabel}.`,
    ``,
    `## Canvas & Aspect Ratio`,
    `- Exact SVG root attributes: \`xmlns="http://www.w3.org/2000/svg" width="${wMm}mm" height="${hMm}mm" viewBox="0 0 ${wMm} ${hMm}"\``,
    `- Aspect ratio: wide horizontal banner (${aspectRatio} : 1).`,
    `- Wrapping behavior:`,
    `  - The left edge (\`x = 0\`) meets the right edge (\`x = ${wMm}\`) seamlessly around the equator. Align horizontal bands, waves, or borders at both edges so the pattern loops without a seam.`,
    `  - Keep key motifs inside the middle 80% vertically (\`y = ${marginYMin}\` to \`${marginYMax}\`); shapes near the top or bottom edges compress horizontally when mapped onto the curved poles.`,
    ``,
    `## Colors & Line Weight`,
    colorSection,
    `- Keep minimum spacing between parallel lines or small details >= \`${minTipWidth} mm\` so ink does not bleed together.`,
    ``,
    `## SVG Technical Rules`,
    `- Output ONLY valid standalone SVG XML (\`<svg ...>...</svg>\`).`,
    `- Use simple vector primitives only: \`<path>\`, \`<circle>\`, \`<rect>\`, \`<ellipse>\`, \`<polygon>\`, \`<polyline>\`, \`<line>\`.`,
    `- Convert any lettering to \`<path>\` outlines (do NOT use \`<text>\` elements).`,
    `- NO raster \`<image>\`, NO CSS \`<style>\` classes, NO gradients, filters, shadows, masks, or clip-paths.`,
    `- Put explicit \`stroke="..."\` and \`fill="..."\` attributes directly on elements or \`<g>\` groups.`,
    ``,
    `## Design Request (Edit below)`,
    `[Describe your desired pattern, motif, or text here — e.g., geometric Easter band with stars and waves]`,
  ].join('\n');
}
