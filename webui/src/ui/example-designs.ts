export interface ExampleDesignGroup {
  label: string;
  items: readonly { label: string; path: string }[];
}

const BUNDLED_SVGS = import.meta.glob('../../../designs/**/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export function getExampleDesignSvg(relPath: string): string | undefined {
  return BUNDLED_SVGS[`../../../designs/${relPath}`];
}

export const EXAMPLE_DESIGN_GROUPS: readonly ExampleDesignGroup[] = [
  {
    label: 'Calibration & Test',
    items: [
      { label: 'Equator Line', path: 'test-equator-line.svg' },
      { label: 'Meridian Lines', path: 'test-meridian-lines.svg' },
      { label: 'Grid & Circles', path: 'test-grid-circles.svg' },
      { label: 'Hatch Solids', path: 'test-hatch-solids.svg' },
      { label: 'Curves & Rings', path: 'test-curves-rings.svg' },
    ],
  },
  {
    label: 'Easter Eggs',
    items: [
      { label: '01 Spring Carousel', path: 'easter/01-spring-carousel.svg' },
      { label: '02 Chevron Band', path: 'easter/02-chevron-band.svg' },
      { label: '03 Polka Dots', path: 'easter/03-polka-dots.svg' },
      { label: '04 Tulip Garden', path: 'easter/04-tulip-garden.svg' },
      { label: '05 Bunny Silhouettes', path: 'easter/05-bunny-silhouettes.svg' },
      { label: '06 Diamond Argyle', path: 'easter/06-diamond-argyle.svg' },
      { label: '07 Butterfly Meadow', path: 'easter/07-butterfly-meadow.svg' },
      { label: '08 Basket Weave', path: 'easter/08-basket-weave.svg' },
      { label: '09 Daisy Chain', path: 'easter/09-daisy-chain.svg' },
      { label: '10 Easter Scallops', path: 'easter/10-easter-scallops.svg' },
    ],
  },
  {
    label: 'Christmas (60mm Ball)',
    items: [
      { label: '01 Yule Ribbon', path: 'xmas/01-yule-ribbon.svg' },
      { label: '02 Snowflakes', path: 'xmas/02-snowflakes.svg' },
      { label: '03 Pine Forest', path: 'xmas/03-pine-forest.svg' },
      { label: '04 Nordic Knit', path: 'xmas/04-nordic-knit.svg' },
      { label: '05 Candy Stripes', path: 'xmas/05-candy-stripes.svg' },
      { label: '06 Star Garland', path: 'xmas/06-star-garland.svg' },
      { label: '07 Holly Berries', path: 'xmas/07-holly-berries.svg' },
      { label: '08 Christmas Bells', path: 'xmas/08-christmas-bells.svg' },
      { label: '09 Bauble Trio', path: 'xmas/09-bauble-trio.svg' },
      { label: '10 Winter Icicles', path: 'xmas/10-winter-icicles.svg' },
    ],
  },
  {
    label: 'General Geometric',
    items: [
      { label: '01 Mandala Band', path: 'general/01-mandala-band.svg' },
      { label: '02 Bauhaus Blocks', path: 'general/02-bauhaus-blocks.svg' },
      { label: '03 Honeycomb', path: 'general/03-honeycomb.svg' },
      { label: '04 Mountain Waves', path: 'general/04-mountain-waves.svg' },
      { label: '05 Sunburst Rays', path: 'general/05-sunburst-rays.svg' },
      { label: '06 Constellation', path: 'general/06-constellation.svg' },
      { label: '07 Leaf Vine', path: 'general/07-leaf-vine.svg' },
      { label: '08 Spiral Vortex', path: 'general/08-spiral-vortex.svg' },
      { label: '09 Op-Art Checker', path: 'general/09-op-art-checker.svg' },
      { label: '10 Celtic Braid', path: 'general/10-celtic-braid.svg' },
    ],
  },
];
