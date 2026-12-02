import { describe, it, expect } from 'vitest';
import { buildAiSvgPrompt } from './ai-prompt.js';
import { createObjectPreset } from '../geometry/egg-surface.js';
import { createDefaultPens } from '../pens/pens.js';
import { createDefaultMachineSettings } from '../profiles/machine-settings.js';

describe('buildAiSvgPrompt', () => {
  it('includes egg dimensions, viewBox in mm, machine limits, and pen tip width', () => {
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
    expect(prompt).toContain('herbert-b1');
    expect(prompt).toContain('tip width 0.4 mm');
    expect(prompt).toContain('NO gradients');
    expect(prompt).toContain('Design Request');
  });
});
