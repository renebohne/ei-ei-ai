# SVG artwork for Ei-Ei-Ai

How to prepare a design that imports cleanly and plots well — written
for people who make things (Figma, Illustrator, Inkscape, Canva), not
for engineers.

> **Status — December 2026.** The app is in development; the first
> end-to-end plots are the M2 milestone. Everything below describes the
> importer exactly as its contract pins it, and both
> [example designs](../designs/README.md) already obey every rule — you
> can copy from them today. The
> [what-plots-when table](#what-plots-when) says which parts of this
> guide apply when.

## The idea in one minute

Your SVG is a **band** — one strip of artwork that wraps around the egg
or ball and meets itself at a **seam**:

```text
   ┌────────────────────────────┐
   │  crown margin (keep clear) │
   │ ────────────────────────── │ ← full-width elements run edge
   │         artwork            │   to edge and meet themselves
   │ ────────────────────────── │   at the seam, whose position
   │  base margin (keep clear)  │   the app lets you rotate
   └────────────────────────────┘
      roughly 3× wider than tall
```

Three facts drive every rule below:

1. **Strokes are the plot.** A pen draws lines. Every stroked line in
   your file becomes pen travel — that is the entire plot.
2. **Colors are pens.** The app groups strokes by stroke color, and in a
   multi-color run each color means “mount this pen” (the pause-and-swap
   prompts arrive with M3). Two to three colors is the sweet spot.
3. **Nothing disappears silently.** Whatever the importer cannot use is
   named in the import report, with a count. You always know what
   plotted and what did not.

## Five rules of thumb

**1. Draw with strokes — the strokes are the plot.**
Outline it, don't just fill it. Fill areas are remembered but only
plot from M3, as automatic hatching. Pen width is physical, so
`stroke-width` is a real dimension, not decoration:

```text
plotted width (mm) = stroke-width × (object circumference ÷ artboard width)
```

At the examples' scale — 1200 units around a ~140 mm egg —
`stroke-width="3"` plots ≈ 0.35 mm, a standard fine-liner. The same 3
on a fat 80 mm ornament ball (≈ 251 mm around) plots ≈ 0.63 mm. Check
the arithmetic before you blame the pen.

**2. One stroke color per physical pen.**
Every distinct stroke color becomes one pen in the machine. Use 2–3
colors, own 2–3 pens, and prefer plain hex (`#2a2d4e`) or simple names
(`crimson`). The examples label their palettes as pen lists in the file
header — steal the habit.

**3. Landscape artboard, roughly 3:1, exact size free.**
The artboard width becomes the object's full circumference; the height
follows your artboard's own proportions — nothing is padded or
squeezed. So the *number* of units is free; the *ratios* are what
matter. Around 3:1 suits both chicken eggs and typical ornament balls
once the crown and base margins are taken out; anything from 2:1 to
4:1 imports fine.

**4. Full-wrap elements run edge to edge and match at both ends.**
A border that should ring the object must start at the artboard's left
edge and end at its right edge, with matching position *and* direction
at both ends — then it joins invisibly wherever the seam lands. The
seam's position is adjustable in the app, so you can rotate the join
out of sight. (See [`wave-upper`](#spring-carousel--easter-egg) in the
easter example for a full-width seam join.)

**5. Leave text OUT of the file.**
Text elements are skipped and reported — deliberately. Names and
dates arrive with M3 as the app's own single-stroke text tool, placed
on the object with the right font, size, and wrap. Do **not** convert
text to outlines either: outline shapes import as hollow contour
strokes on the default pen — slow, muddy at small sizes, and not the
lettering you designed. Leave the text out and add it in the app.

## What the importer accepts

Drawn (and plotted) — the core set:

| Element | Notes |
|---|---|
| `path` | straight lines, curves (Q/cubic), arcs, multiple subpaths |
| `rect` | sharp or rounded corners |
| `circle`, `ellipse` | |
| `line`, `polyline`, `polygon` | |

Grouping — walked like folders, drawing nothing themselves:

| Element | Notes |
|---|---|
| `svg` (root) | |
| `g` | may carry a stroke children inherit |

Tolerated, no effect on plotting: `<a>` links (walked like a plain
group), and `title` / `desc` / `defs` blocks (silently ignored — handy
for leaving yourself a note in the file). A nested `<svg>` is treated
as a plain group; any position/size attributes on it are ignored, so
flatten your export where your tool offers it.

Transforms: `translate`, `rotate`, `scale`, and `matrix` all compose
correctly through nested groups. Stick to `translate` and `rotate` —
see [avoid `scale()`](#from-your-design-tool) for why.

## What gets skipped — and how you'll know

After import, the app shows a report. It counts, by element type:
what was **skipped** (and why), and which shapes imported with the
**default pen**. Nothing about paint is ever silently dropped.

| Your file has… | The app… |
|---|---|
| `<text>` (letters as text objects) | skips it, reports it |
| `<image>` (embedded photos, PNG) | skips it, reports it |
| `<use>` / symbol references | skips it, reports it — flatten symbols to real shapes before export |
| a `<style>` block, `class=` styling | reports the style block; the shapes still import, but their colors fall to the default pen |
| filter effects (blur, glow) | a pen cannot blur: filters in `<defs>` are ignored, stray filter elements are reported; the shape plots its plain geometry |
| an empty or malformed path, a zero-size shape | skips it, reports it |
| a shape with no stroke anywhere | still imports — with the default black pen, listed in the report so you can fix it |

Hard errors (rare, and always with a readable message instead of a
silent failure): a file that is not valid XML, a file whose root is not
an `<svg>`, or a file with no usable viewBox/size to scale from.

## What plots when

When M2 lands, importing and plotting stroked artwork works end to
end: connect, calibrate against the real object, import, preview,
plot. The rest of the art pipeline arrives with M3.

| Feature | Ships with M2 | Arrives with M3 |
|---|---|---|
| Stroked line art — all seven shape types | ✔ plots | — |
| Stroke colors | captured from day one | color → pen mapping with pause-and-swap prompts |
| Fill areas | captured, not plotted | automatic hatch fills |
| Text | skipped (by design) | the app's own single-stroke text tool |
| Pole distortion correction | not yet — never pre-stretch | spherical correction from the object profile |
| Preview | 2D unrolled view with seam | plus a 3D egg preview |

Both example designs already carry fills, because fills are captured
at import — the same file plots strokes today and hatches richer in
M3. Design once, let the app catch up.

## Designing for real eggs

- **Moderate line density.** A real shell is curved and slightly
  porous; dense parallel texture smears and scores. No parallel
  texture strokes in the examples sit closer than ~6 units apart
  (≈ 0.7 mm on a large egg). Save dense texture for M3's hatch fills,
  which space themselves evenly.
- **High-contrast pens.** Match pen to shell: dark inks (the example's
  deep indigo) pop on white and pale-blue shells; warm brights (the
  example's marigold) or opaque white gel pens read on brown shells.
- **Never pre-stretch.** Old egg-plotter tutorials had you distort the
  artwork in a design tool to compensate for the poles. Don't. Design
  flat — the object profile maps your band onto the measured object,
  and M3's spherical correction handles the pole distortion properly.
- **Eggs vary.** Every egg is a different size; the app scales your
  band to the measured circumference, so measure per egg.
- **Keep the crown and base margins clear** (rule 3): the holder grips
  the egg near the poles and the pen cannot reach them anyway.

## Designing for ornament balls

- **Full-wrap borders close into rings.** Run them edge to edge
  (`ribbon-top` and `ribbon-bottom` in the
  [xmas example](#yule-ribbon--ornament-ball)) and they join
  seamlessly at the seam.
- **Repeating rhythms should tile.** Pick a repeat that divides into
  the artboard width, like the example's 80-unit stripe rhythm — the
  gap that wraps across the seam then equals every other gap, and the
  seam becomes invisible. Or ignore all that and rotate the seam
  position in the app until the join hides behind the object.
- **Spheres wrap evenly** — no pole pinch to design around. Keep the
  crown/base margins clear anyway: the ball is held top and bottom,
  and the hanging cap lives up there.
- **Ball surfaces** (glass, plastic) take finer pens than eggshell; the
  example's 2.5-width snowflake strokes are a good floor.

## From your design tool

All four tools export the SVG this guide assumes (SVG 1.1, shapes +
paths). A few settings make the difference:

- **Standard paint forms are handled.** Colors may sit directly on the
  shape (`stroke="…"`), inside an inline `style` attribute
  (`style="stroke:…"` — what Figma and Illustrator exports emit), or
  on a parent group for children to inherit. All three resolve; inline
  style outranks a presentation attribute on the same element, which
  outranks the inherited group value. The examples demonstrate every
  form.
- **Avoid CSS-class export modes.** If your tool offers a choice
  (Illustrator's “Internal CSS” / “Style Elements”), pick the mode
  that puts styles *on the shapes* (presentation attributes or inline
  styles). Class styling in a `<style>` block is the known v1 gap:
  geometry still imports, colors fall to the default pen, and the
  report names the style block so you see why.
- **Avoid `scale()` transforms.** Geometry under a `scale()` imports
  correctly, but pen width does not follow the scale — your design
  tool's preview (which thickens strokes) will not match the plotted
  width. Author at final size and use only `translate` and `rotate`;
  both examples do exactly that.
- **Flatten, embed nothing.** No `<use>`/symbols, no raster images, no
  filters. Flat colors only — gradients are not part of the import
  contract, and a pen can't render them anyway.
- **Watch Figma's “Outline stroke.”** It converts your strokes into
  filled silhouette shapes — fill-only shapes import with the default
  pen, not the width and color you drew. Keep strokes as strokes.
- **Inkscape users:** the app replaces the old Inkscape egg extensions
  entirely; just save as plain SVG.
- **Canva:** download as SVG where the option is available and keep to
  lines and shapes.

## The example designs

Two hand-drawn, wrap-around designs live in
[`designs/`](../designs/README.md) — download them, plot them as-is,
or take them apart as starting points (MIT-licensed). Their file
headers carry the same rule-by-rule index you'll find here, with
stable element ids so you can find each demo.

Between them, the two files use **all seven supported shape types**.

### Spring Carousel — easter egg

`designs/easter-egg-example.svg` — 66 stroked shapes, two pens.
Indigo `#2a2d4e` (pen 1) + marigold `#e07a3f` (pen 2); artboard
1200×400.

| Rule | See, in the file |
|---|---|
| Full-width seam join | `wave-upper`, `wave-lower` — run x=0→1200 on a uniform 200-unit rhythm; start and end share position and tangent, so the ribbon closes smoothly at the seam |
| Inline `style` stroke (the real export form) | `chick-wing` — `style="stroke:…"` overrides the chick group's ink |
| Group-inherited stroke | `dots-1`…`dots-4`, `band-dots` — plain circles that inherit their group's marigold |
| Child overrides the group | `flower-left`, `flower-right` — petals inherit; centers and leaves carry their own ink |
| Presentation attributes | `sprig-1`, the wave paths, the flower centers |
| Fill, for M3 hatching | `chick-body` (`#f8c95c`), `chick-cheek` (`#f4a882`) |
| Local coordinates in groups | the daisies and the chick are authored around (0,0) inside `translate()` groups; petals rotate about the flower center |
| Crown/base margins | nothing above y=20 or below y=380 |

### Yule Ribbon — ornament ball

`designs/xmas-ball-example.svg` — 36 stroked shapes, three pens.
Crimson `#a3282e` (pen 1) + pine `#2e5b3f` (pen 2) + gold `#c9962a`
(pen 3); artboard 1200×400.

| Rule | See, in the file |
|---|---|
| Borders closing into rings | `ribbon-top`, `ribbon-bottom` — x=0→1200, joining at the seam |
| A rhythm that tiles across the seam | `ribbon-stripes` — an 80-unit rhythm; the gap wrapping the seam equals every other gap (the one missing slot is the star's window) |
| Inline `style` stroke | `band-star` |
| Group-inherited stroke | `sparkles`, `flakes`, `snow-base`, and both hanging ornaments — every part inherits; each ball adds only a fill |
| Presentation attributes | border lines, stripes, the snow trios |
| Fill, for M3 hatching | the two ornament balls (`#a3282e`, `#c9962a`) |
| `rect` and `polygon` demos | the ornament caps, the star medallion |
| Crown/base margins | nothing above y=20 or below y=380 |

## For makers: how the importer reads your file

The import contract, in brief — pinned test by test in
[`webui/src/svg/import.test.ts`](../webui/src/svg/import.test.ts)
(the header comment is the contract) with fixtures in
`webui/src/svg/__fixtures__/`.

- **Units.** The root viewBox maps onto an `objectWidthMm`-wide band:
  uniform scale `s = objectWidthMm ÷ viewBoxWidth`, viewBox min-x/min-y
  → (0, 0). Height follows the aspect ratio — import never letterboxes;
  where the band sits on the physical object is decided later, by the
  object profile. y stays down, exactly as authored. No viewBox? Then
  width/height attributes are the extent; `Npx` counts as N units and
  `Nmm` converts at 96⁄25.4 units per mm. No viewBox and no usable
  width → a readable `bad-viewbox` error. `stroke-width` scales by the
  same `s` (and by nothing else — not even transforms).
- **Paint cascade.** Stroke resolves from the element's `style`
  attribute first, then its `stroke` presentation attribute, then the
  nearest ancestor's value (same order at every level). No stroke
  anywhere, or `stroke="none"`: the shape still imports with the
  default black stroke of 1 unit × `s`, and is counted in the report's
  default-stroke list, aggregated by tag. Fill is captured on every
  polyline with the same cascade; absent or `none` resolves to `null`
  (a deliberate deviation from SVG's initial black fill).
- **Known v1 limitation.** CSS-class styling (`<style>` blocks,
  `class=`) is not parsed: geometry imports, the stroke falls to the
  default, and the `<style>` element itself is reported as skipped so
  the reason is visible.
- **Structure walk.** Containers: `svg`, `g`, `a`. A nested `<svg>` is
  a transparent container — its own x/y/width/viewBox are ignored.
  `defs`, `symbol`, `title`, `desc`, `metadata` are silently ignored
  (never rendered per the SVG spec, so never reported). An unparseable
  `transform` skips that element's whole subtree as `invalid` — geometry
  at a silently wrong position is worse than a visible skip.
- **The report.** `skipped` counts elements that produced no output, by
  (tag, reason): `unsupported` (text, image, use, unknown tags, style —
  subtree-granular), `invalid` (spec-broken input), `empty` (valid but
  no geometry). It is never about paint. `defaultStrokes` counts the
  default-pen imports by tag.
- **Errors** throw readable errors, never silence: `xml-parse`,
  `no-svg-root`, `bad-viewbox`.

## Pre-flight checklist

Run down this list before you import; both examples pass every line.

- [ ] Landscape artboard, roughly 3:1 (2:1–4:1 is fine)
- [ ] Top and bottom margins kept clear (crown and base)
- [ ] Every drawable shape carries a stroke — its own, in `style`, or
      inherited from a group
- [ ] 2–3 stroke colors; each color is a pen you actually own
- [ ] `stroke-width` matches your pen tip at the plotted scale
- [ ] No text, no images, no `use`/symbols, no filters, no gradients
- [ ] No `class=` styling or `<style>` blocks — styles sit on shapes
- [ ] Only `translate`/`rotate` transforms; anything scaled is authored
      at final size
- [ ] Full-wrap bands run edge to edge and match at both ends
