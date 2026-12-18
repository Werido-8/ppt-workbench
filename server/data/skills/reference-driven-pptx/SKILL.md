---
name: reference-driven-pptx
description: Build polished, editable 16:9 PowerPoint pages that faithfully reproduce a reference design image (or a high design bar) using native text/shapes plus code-drawn isometric illustrations. Use when the user gives a mockup/screenshot to match, or asks for enterprise-grade, illustration-rich slides rather than text-and-box decks.
---

# Reference-driven PPTX (editable text + code-drawn illustrations)

Goal: slides that look like a designed product page (industrial/tech keynote quality) **and** stay editable.
The method is a 3-layer build, a shared coordinate system, and a render–look–fix loop.

```
layer 1  background image      (full-slide PNG/JPG: soft gradient, faint skyline/hills)
layer 2  illustrations         (SVG drawn in code -> transparent PNG via headless Chrome)
layer 3  native PPT objects    (all titles, body text, cards, icons, lines, numbers — editable)
```

Everything a person might want to retype lives in layer 3. Only things that cannot be native
(isometric scenes, glow, textures, mapped screenshots) go into layer 2.

## 0. Tools in this skill

| file | use |
|---|---|
| `scripts/iso_kit.py` | isometric drawing kit: `Iso.p()` projection, `box`, `rslab` (rounded slab), `cyl`, `cooling_tower`, `lattice`, `tree`, `glow3` (glowing line), `chip`/`tag` (pill labels with leader), equipment presets (`plant_block`, `transformer`, `pylon`, `comm_tower`, `comm_room`, `monitor`, `doc_stack`, `small_building`), `image_on_plane` (map a real screenshot onto an iso plane), `face_text` (text on a slab face) |
| `scripts/render_svg.py` | `python3 render_svg.py in.svg out.png 4` → transparent hi-res PNG (add `white` for previews) |
| `scripts/make_icons.js` | recoloured lucide line icons → SVG (render to PNG with render_svg.py) |
| `scripts/qa_render.sh` | pptx → pdf → per-page PNG for visual QA |
| `templates/build_template.js` | pptxgenjs skeleton with the helpers (text, slant bar, header, conclusion line, card, icon badge) |
| `examples/` | complete working 2-page example (illustrations + full-slide leader overlay + build script) |
| `references/design_rules.md` | measurements, typography scale, palette, pitfalls checklist |

Dependencies: `pptxgenjs`, `playwright` (+ a Chromium/Chrome), `Pillow`, LibreOffice + `pdftoppm` for QA, `react-icons`/`react`/`react-dom` for icons. If a pptx skill is available, also follow its pptxgenjs gotchas and run its `validate.py`.

## 1. Read the brief and the reference before touching code

1. Write down (for yourself) per page: the one message, the reading order, the hero visual, and what is text vs. picture.
2. If a reference image is given, **measure it**: open it, note its pixel width (e.g. 1672 px = 10 in → 167.2 px/in), and convert the box of every element (title, tabs, cards, columns, dividers, conclusion line) to inches. Keep a small table. This is what makes the result "精准还原".
3. Extract the palette from the reference (primary, accent, text navy, light tints, background) and the motif (e.g. slanted bar before titles, parallelogram number tabs, icons in tinted circles, italic conclusion line with trailing hairline).
4. Content accuracy pass: no invented numbers, mark illustrations as 示意, keep "AI assists / experts confirm" where safety or operations are involved, never present potential directions as finished results.

## 2. Coordinate system (the trick that makes alignment exact)

- Slide = 10 × 5.625 in. Use **100 SVG units = 1 inch** for every illustration.
- An illustration placed at slide (X, Y) in inches with size (w, h) is an SVG of `w*100 × h*100` units.
  Any point (u, v) inside it is at slide `(X + u/100, Y + v/100)`.
- For pages where illustration lines must touch native text (leader lines, callouts), make the illustration a
  **full-slide overlay (1000 × 562.5 units)** and draw the leader lines inside it, ending exactly at the
  coordinates where native text boxes sit (keep these in a small JSON shared by the SVG script and the build script — see `examples/page2_layout.json`).

## 3. Drawing illustrations (layer 2)

- Isometric "white clay" style reads as premium and is easy to generate: white tops, light left faces, slightly darker right faces, thin soft edges, one brand accent (green/teal or blue) for stripes, glow lines, highlighted nodes; one warm accent (amber) only for a highlighted path.
- Draw back-to-front (sort by x+y). Put soft blurred ellipse shadows under slabs and objects.
- Use `rslab` for rounded platforms; a thick coloured slab with `face_text` reads as a "foundation/platform" layer.
- Pill chips with a leader dot (`tag`) label objects; keep chip text ≤ 6 CJK chars.
- Fold real evidence in: `image_on_plane()` maps a real screenshot onto a plate, recoloured (`tealmono` filter) and semi-transparent, with a clean highlighted network on top. Never just paste a framed screenshot.
- Render at scale 3–5 (≥ 300 px/in). Preview at 1.5 with a white background and **look at it** before building the slide.

## 4. Native layer (layer 3) with pptxgenjs

Start from `templates/build_template.js`. Rules:
- One font family (e.g. Microsoft YaHei for Chinese decks). Title 21–24 pt bold navy; lead 9.5 pt grey; section/tab 11 pt bold; body 8.5–9.5 pt; captions/footnotes 7 pt.
- Every text box `margin: 0`, explicit `w`/`h`, `valign: "top"` (or middle for single lines in tabs).
- Cards: white rounded rectangle, 0.75 pt light border, soft outer shadow; inner bubbles with a light tint.
- Icons: PNG line icons in the brand colour inside a tinted circle/rounded square.
- Gradients are not native: render small gradient strips (e.g. tab bands) as PNG.
- Put speaker notes on every page.

## 5. Render–look–fix loop (mandatory, usually 2–4 rounds)

```
node build.js && bash scripts/qa_render.sh deck.pptx      # writes page-1.png, page-2.png …
```
Open every page image and check, in this order:
1. Text overflow / a single CJK character or "·" wrapped onto its own line (most common). Fix by shortening copy or widening the box — never shrink below ~8 pt.
2. Native text colliding with the illustration (lead text over a chimney, labels over chips).
3. Leader lines: start just after the title text, end on a visible object, no crossing of other text.
4. Alignment: tabs, columns, card internals share edges; equal gaps.
5. Visual weight: one clear hero per page; no large dead areas; background not louder than content.
Then re-render only what changed. LibreOffice substitutes fonts, so leave ~5–10 % slack in widths.

## 6. Deliverables

- the `.pptx` (validated) + one PNG render per page, sent together.
- Tell the user which parts are native/editable and which are images (illustrations and the labels inside them).

See `references/design_rules.md` for the measurement table template, palettes and the full pitfalls list.
