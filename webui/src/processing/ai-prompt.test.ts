import { describe, it, expect } from 'vitest';
import { buildAiSvgPrompt } from './ai-prompt.js';
import { createObjectPreset } from '../geometry/egg-surface.js';
import { createDefaultPens } from '../pens/pens.js';
import { createDefaultMachineSettings } from '../profiles/machine-settings.js';

describe('buildAiSvgPrompt', () => {
  it('includes canvas dimensions, aspect ratio, color, and pen-plotter SVG rules without hardware jargon', () => {
    const dims = createObjectPreset('chicken');
    const machine = createDefaultMachineSettings('eggduino-legacy');
    const pens = createDefaultPens();

    const prompt = buildAiSvgPrompt({
      dims,
      machine,
      pens,
      singlePenMode: true,
      activePenId: pens[0].id,
      fillMode: 'hatch',
    });

    expect(prompt).toContain('viewBox="0 0 135.1');
    expect(prompt).toContain('Aspect ratio:');
    expect(prompt).toContain('stroke-width="0.4"');
    expect(prompt).toContain(pens[0].color);
    expect(prompt).toContain('NO gradients');
    expect(prompt).toContain('Design Request');
    expect(prompt).not.toContain('steps/rev');
    expect(prompt).not.toContain('asymmetry');
    expect(prompt).not.toContain('herbert-b1');
  });

  it('lists all pen hex colors and stroke-widths in multi-pen mode', () => {
    const dims = createObjectPreset('sphere');
    const machine = createDefaultMachineSettings('eggduino-legacy');
    const pens = createDefaultPens();

    const prompt = buildAiSvgPrompt({
      dims,
      machine,
      pens,
      singlePenMode: false,
      activePenId: pens[0].id,
      fillMode: 'none',
    });

    expect(prompt).toContain('Multi-color line art');
    for (const p of pens) {
      expect(prompt).toContain(p.color);
    }
    expect(prompt).toContain('fill="none"');
  });
});
