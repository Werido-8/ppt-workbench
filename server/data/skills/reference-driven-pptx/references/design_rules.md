# Design rules and measurements

## Measuring a reference image

```
ppi = image_width_px / 10.0          # slide is 10 in wide
inch = px / ppi
```
Fill a table before coding, e.g. (reference 1672 × 941 px → 167.2 px/in):

| element | px box (x, y, w, h) | inches |
|---|---|---|
| title | 90, 70, 910, 60 | 0.54, 0.42, 5.44, 0.36 |
| stage tab 01 | 50, 238, 450, 34 | 0.30, 1.42, 2.69, 0.20 |
| AI card | 1145, 295, 490, 365 | 6.85, 1.76, 2.93, 2.18 |
| … | | |

Font size from cap height: a CJK glyph of height h px ≈ (h / ppi) × 72 pt × 0.95.

## Typography scale (10 × 5.625 in slide)

| role | size | style |
|---|---|---|
| eyebrow (e.g. `ONTOLOGY · 本体是什么`) | 9–9.5 pt | bold, accent colour, charSpacing 1.5 |
| title | 21–24 pt | bold, navy |
| lead | 9.5 pt | grey, line spacing 1.3, ≤ 2 lines |
| tab / column heading | 11–13 pt | bold navy, numbers in accent |
| body | 8.5–9.5 pt | ink, line spacing 1.2–1.35 |
| conclusion line | 13 pt | bold italic navy + trailing hairline |
| caption / footnote | 7 pt | light grey |

## Palettes that worked

Green-teal industrial (reference-matched): navy `14293C`, teal `1D8A6C`, green `2BB07F`/`27C281`, mint `7FD9B4`, tint `E8F3EF`, amber highlight `F2B233`, grey text `5F7183`, hairlines `E1E8EC`, background gradient `FBFCFC → F2F6F5`.

Blue industrial: navy `12263A`, blue `285A83`, industrial blue `2F6FB3`, teal `2E8F8A`, amber `D2882C`.

Rule: one dominant accent, one warm highlight used once per page, everything else white/grey.

## Recurring layout patterns

- **Header**: eyebrow → slanted accent bar + title → lead; right side either a "problem" list with icons and hairlines, or a progression line (dots from light to dark).
- **Three-stage flow** (what it is): `01 real world → 02 model → 03 AI use`, parallelogram number tabs on gradient bands, `»` chevrons between stages, stage 3 as a native card.
- **Hub with four values** (why it matters): central iso scene on a coloured foundation slab; four value blocks (icon badge, number + title, 2–3 line text) in two side columns; leader lines from the title end to specific objects in the scene.
- **Bottom strip**: four items with icon circles, separated by short vertical hairlines; then a conclusion line.

## Pitfalls checklist (seen in practice)

- A long CJK line wraps one orphan character (`场\n景`) → shorten copy; check every line in the render.
- Separator lines placed under a row whose text wrapped → text overlaps the line.
- Lead text overlapping the top of a tall illustration (chimney) → shorten lead to one line or lower the scene.
- Leader lines crossing the whole scene because the anchor is on the other side → anchor each side's leaders on that side.
- Chips inside the illustration covering equipment → move chips outside the platform edge with a leader.
- pptxgenjs: hex colours without `#`; never share option objects between calls; no gradients (use PNG); `margin: 0` on text; `rectRadius` only on ROUNDED_RECTANGLE.
- Background art too dark/blocky → keep skyline ≤ 10 % contrast against the background.
- Do not claim mapped screenshots or sample Q&A are real results — label as 示意 / 局部.
