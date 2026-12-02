# Example & Calibration Designs

Plot-ready, stroke-first SVG designs for Ei-Ei-Ai:

- **Root (`designs/`)** — Calibration & hardware test patterns:
  - `test-equator-line.svg` — single equator ring for checking home alignment & `invertEgg`
  - `test-meridian-lines.svg` — meridian lines for checking pen-arm travel & latitude bounds
  - `test-grid-circles.svg` — lat/lon grid + circles for spherical distortion verification
  - `test-hatch-solids.svg` — filled shapes for testing per-pen hatch algorithms
  - `test-curves-rings.svg` — smooth Bezier curves & concentric rings
- **[`easter/`](easter/)** — 10 Easter egg designs (`360×120 mm`, starting with [`01-spring-carousel.svg`](easter/01-spring-carousel.svg))
- **[`xmas/`](xmas/)** — 10 Christmas ornament designs (`188.5×68.1 mm`, `±65°` matched to the `60 mm` **Sphere / Ball** preset, starting with [`01-yule-ribbon.svg`](xmas/01-yule-ribbon.svg))
- **[`general/`](general/)** — 10 geometric & botanical designs (`360×120 mm`)

See [docs/svg-guide.md](../docs/svg-guide.md) for the full SVG import specification.

---

## Spring Carousel — easter egg

**File:** [`easter/01-spring-carousel.svg`](easter/01-spring-carousel.svg) ·
66 stroked shapes · 2 pens

A confetti ring near the crown, a carousel of daisies, dot trios and a
friendly chick at the equator, and a full-width double-wave ribbon
toward the base.

Palette (strokes are pens):

| Pen | Color | Appears on |
|---|---|---|
| 1 | deep indigo `#2a2d4e` | sprigs, flower centers and leaves, the chick, the wave ribbon |
| 2 | warm marigold `#e07a3f` | confetti dots, dot trios, daisy petals, wave dots, the chick's wing |

Remembered for M3 hatch fills (not plotted in v1): chick body
`#f8c95c`, chick cheek `#f4a882`.

What it demonstrates — find by id in the file:

- **Seam join** — `wave-upper`/`wave-lower` run edge to edge and match
  in position and tangent at both ends, so the ribbon closes smoothly
  wherever the seam wraps.
- **Inline `style` stroke** (the real Figma/Illustrator export form) —
  `chick-wing`, overriding its group's ink.
- **Group-inherited stroke** — `dots-1`…`dots-4`, `band-dots`.
- **Child overriding its group** — petals of `flower-left`/
  `flower-right` inherit; centers and leaves override.
- **Fills captured for M3** — `chick-body`, `chick-cheek`.

---

## Yule Ribbon — christmas ball

**File:** [`xmas/01-yule-ribbon.svg`](xmas/01-yule-ribbon.svg) ·
36 stroked shapes · 3 pens

Gold sparkle stars and pine snowflakes near the crown, a full-width
crimson ribbon with gold stripes and a star medallion at the equator,
two hanging ornaments, and light snow toward the base.

Palette (strokes are pens):

| Pen | Color | Appears on |
|---|---|---|
| 1 | crimson `#a3282e` | ribbon borders, snow trios, hanging ornament A |
| 2 | pine green `#2e5b3f` | snowflakes |
| 3 | gold `#c9962a` | sparkle stars, ribbon stripes, star medallion, hanging ornament B |

Remembered for M3 hatch fills (not plotted in v1): the two ornament
balls, `#a3282e` and `#c9962a`.

What it demonstrates — find by id in the file:

- **Borders closing into rings** — `ribbon-top`/`ribbon-bottom` run the
  full width and join at the seam.
- **A rhythm that tiles across the seam** — `ribbon-stripes` repeat on
  an 80-unit rhythm; the gap wrapping the seam equals every other gap
  (the one missing slot is the star medallion's window).
- **Inline `style` stroke** — `band-star`.
- **Group-inherited stroke** — `sparkles`, `flakes`, `snow-base`, both
  hanging ornaments.
- **Fills captured for M3** — the two ornament balls.

Between them, the two designs use all seven supported shape types
(`path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`).
