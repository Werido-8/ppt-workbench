# Native PPTX Template Reuse & Free-Form Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable importing real 16:9 `.pptx`/`.potx` templates as native packages with full slide/slot parsing, template-aware AI slide selection & slot filling, high-fidelity web workbench free-form editing, and lossless OOXML clone + delta-patch PPTX export.

**Architecture:** Preserve uploaded `.pptx` files in `storage/templates/<id>.pptx` and extract media into `storage/assets/tpl-<id>/`. Parse every slide into a `NativeTemplateSlide` prototype whose elements carry `ooxmlId` anchors and slot metadata; drive LLM/offline generation from the template's Page Catalog; render gradients/shadows/dashes/connectors/charts in `SlideView` with full free-form canvas editing; export by cloning original slide XML via `jszip` + `@xmldom/xmldom` while leaving untouched elements byte-identical and patching only modified/deleted/added nodes.

**Tech Stack:** TypeScript 5.9, Node.js `>=22.5` (built-in `node:sqlite`), Fastify 5, `jszip`, `@xmldom/xmldom`, Zod 3, React 19, Zustand 5, Vite 7, Vitest 3.

**Spec:** `docs/superpowers/specs/2026-12-21-native-pptx-template-design.md`

## Global Constraints

- Runtime: Node.js `>=22.5` (use `D:\Environments\Node\nvm\v22.24.0` in `PATH` on this machine), pnpm 10, zero external binary dependencies (no LibreOffice / PowerPoint COM required).
- Dependency floor: Only `@xmldom/xmldom` (pure JS, zero native build) may be added to `@pptw/server`; zero new dependencies in `@pptw/core` or `@pptw/web` (strict Vite production CSP: `font-src 'self' data:`, `script-src 'self'`).
- Security: Every uploaded archive passes `assertZipSafe`; XML containing `<!DOCTYPE` or `<!ENTITY` is rejected; image URLs allow only `data:image/...`, `/assets/<projectId>/<file>`, or `/assets/tpl-<templateId>/<file>`; all XML text written via DOM `createTextNode`.
- Coordinate contract: `SLIDE_W = 1280`, `SLIDE_H = 720` unchanged; native import accepts 16:9 aspect ratios (`1.70 <= cx/cy <= 1.85`) scaling by actual `slideSize.cx/1280` and `slideSize.cy/720` and inverting on export.
- Backward compatibility: All existing procedural built-in templates, JSON template imports, legacy decks, and existing Vitest suites must keep passing without regressions.

## Review Focus

1. **Duplicate cloning of a chart-bearing template slide**: Cloning the same template slide twice into one deck must create two distinct `ppt/charts/chart<N>.xml` parts with updated `.rels` and `[Content_Types].xml` overrides so editing slide A's chart never mutates slide B's chart (covered in Task 4).
2. **Copying/pasting a template element in the workbench (`Ctrl+C`/`Ctrl+V`/`Ctrl+D`)**: Cloned elements must strip `ooxmlId`, `ooxmlOrigin`, and `slotId` so export appends them as new OOXML shapes instead of colliding with or overwriting the original node (covered in Task 1 & Task 7).
3. **Deleting a native template still referenced by existing projects/versions**: Must hide `<id>.json` from the template library while retaining `<id>.pptx` and `storage/assets/tpl-<id>/` so existing projects never suffer broken images or broken OOXML exports (covered in Task 3).
4. **Zero-slide `.potx` and non-16:9 `.pptx` uploads**: 0-slide `.potx` must gracefully fall back to `theme-only` import with a clear indicator; 4:3 `.pptx` in `native` mode must return HTTP 400 with actionable guidance (covered in Task 2 & Task 3).
5. **XML special characters (`&`, `<`, `>`, quotes) and multi-paragraph newlines in text edits + missing `.pptx` base package**: Text edits must never corrupt XML or lose first-paragraph styling; missing `<id>.pptx` on export must fall back to `pptxgenjs` and emit `X-PPTW-Export-Warning` (covered in Task 4).

---

### Task 1: Core Data Model, Validation & Patch Protocol Extensions

**Files:**
- Modify: `packages/core/src/model.ts`
- Modify: `packages/core/src/template.ts`
- Modify: `packages/core/src/validate.ts`
- Modify: `packages/core/src/patch.ts`
- Modify: `packages/core/src/check.ts`
- Modify: `server/src/export/pptx.ts`
- Test: `packages/core/test/core.test.ts`

**Interfaces:**
- Consumes: Existing `@pptw/core` types (`BaseElement`, `SlideElement`, `Slide`, `Deck`, `Template`, `PatchOp`).
- Produces:
  - `GradientFill`, `ShadowSpec`, `ChartElement`, `OoxmlOrigin` in `packages/core/src/model.ts`
  - Extended `ShapeKind` (`'rect' | 'roundRect' | 'ellipse' | 'triangle' | 'line' | 'chevron' | 'parallelogram' | 'connector' | 'custom'`)
  - Extended `BaseElement` (`ooxmlId?: string`, `ooxmlOrigin?: OoxmlOrigin`, `slotId?: string`, `maxChars?: number`)
  - Extended `Slide` (`sourceTemplateId?: string`, `sourceSlideIndex?: number`, `archetype?: string`, `masterElements?: SlideElement[]`, `background.gradient?: GradientFill`)
  - Extended `Deck` (`nativeTemplateId?: string`)
  - `TemplateSlot`, `NativeTemplateSlide`, `TemplateMediaAsset`, extended `Template` (`kind`, `sourcePptx`, `slideSize`, `nativeSlides`, `mediaAssets`), `SlideContent.templateSlideIndex?: number` in `packages/core/src/template.ts`
  - Updated `isAllowedImageSrc(src, projectId)` allowing `/assets/tpl-<id>/<file>` and `validateElement`/`validateDeck` supporting `chart` and new shape/style fields.

- [ ] **Step 1: Write failing unit tests in `packages/core/test/core.test.ts`**

Add tests asserting:
1. `isAllowedImageSrc('/assets/tpl-custom1/image1.png', 'proj_abc')` returns `true`, while `isAllowedImageSrc('/assets/other_proj/a.png', 'proj_abc')` returns `false` and `isAllowedImageSrc('https://evil.com/x.png', 'proj_abc')` returns `false`.
2. `validateDeck` accepts a `Deck` with `nativeTemplateId`, `Slide.sourceSlideIndex`, `Slide.masterElements`, `ShapeElement` with `gradient`, `shadow`, `stroke.dash: 'dash'`, `shape: 'connector'`, `ImageElement` with `clipShape: 'ellipse'`, and `ChartElement` (`type: 'chart'`, `chartKind: 'column'`, `categories`, `series`).
3. `validateDeck` rejects a `ChartElement` with non-array `categories` or non-numeric `series[0].values`.
4. `checkScope` rejects `update_element` attempting to modify `ooxmlId`.

- [ ] **Step 2: Run core tests to verify they fail**

Run: `pnpm --filter @pptw/core test`
Expected: FAIL on new assertions (`isAllowedImageSrc`, `chart` validation, `ooxmlId` scope check).

- [ ] **Step 3: Extend `packages/core/src/model.ts` and `packages/core/src/template.ts`**

Add the exact types specified in `Interfaces` above, export them from `packages/core/src/index.ts` (already `export * from './model'; export * from './template';`). Include `OoxmlOrigin = { x: number; y: number; w: number; h: number; rotation?: number; text?: string; src?: string; fill?: ColorRef | null; strokeColor?: ColorRef | null; fontSize?: number; bold?: boolean; color?: ColorRef; align?: TextStyle['align']; rowsHash?: string; chartHash?: string }` to enable exact dirty-detection in `ooxmlPatcher.ts`.

- [ ] **Step 4: Update `packages/core/src/validate.ts`, `packages/core/src/patch.ts`, `packages/core/src/check.ts`, and `server/src/export/pptx.ts`**

- `validate.ts`: allow `m[1].startsWith('tpl-')` in `isAllowedImageSrc`; add `'connector'` and `'custom'` to `SHAPES`; validate `type: 'chart'` (`chartKind`, string `categories`, `{ name: string, values: number[] }` `series`); validate optional `masterElements`.
- `patch.ts`: add `'ooxmlId'` to `FORBIDDEN_SET_KEYS`.
- `check.ts`: skip overflow checks on `chart` elements safely; honor `e.maxChars` when present.
- `server/src/export/pptx.ts`: add `connector: 'line'` and `custom: 'rect'` to `SHAPE_MAP`; handle `case 'chart'` in `addElement` by rendering a clean fallback table of `categories`/`series` so `pptxgenjs` fallback never throws on native decks.

- [ ] **Step 5: Run tests and workspace typecheck**

Run: `pnpm --filter @pptw/core test` and `pnpm -r typecheck`
Expected: PASS (0 failures, 0 TS errors).

- [ ] **Step 6: Commit**

```bash
git add packages/core server/src/export/pptx.ts
git commit -m "feat(core): extend slide/template model, validation, and patch guards for native PPTX"
```

---

### Task 2: OOXML Deep Parser & Slot/Archetype Classifier

**Files:**
- Modify: `server/package.json` (add `@xmldom/xmldom`)
- Create: `server/src/templates/ooxmlUtils.ts`
- Create: `server/src/templates/pptxParser.ts`
- Test: `server/test/pptxParser.test.ts`

**Interfaces:**
- Consumes: `assertZipSafe` (`server/src/refs/zipGuard.ts`), `extractThemeFromPptx` (`server/src/templates/pptxTheme.ts`), `@pptw/core` types from Task 1.
- Produces:
  - `server/src/templates/ooxmlUtils.ts`:
    - `parseXmlSafe(xml: string): Document` (throws if `<!DOCTYPE` or `<!ENTITY` detected)
    - `serializeXml(doc: Node): string`
    - `childByLocal(parent: Element, localName: string): Element | null`
    - `childrenByLocal(parent: Element, localName: string): Element[]`
    - `descendantsByLocal(parent: Element | Document, localName: string): Element[]`
    - `parseRels(relsXml: string | undefined): Map<string, { type: string; target: string }>`
    - `resolveZipPath(baseDir: string, target: string): string`
    - `resolveSchemeColor(clrNode: Element, schemeMap: Record<string, string>): { hex: string; opacity?: number; schemeKey?: string } | null`
  - `server/src/templates/pptxParser.ts`:
    - `export type ParseNativeResult = { kind: 'native'; name: string; theme: Theme; slideSize: { w: number; h: number; cx: number; cy: number }; nativeSlides: NativeTemplateSlide[]; mediaFiles: { filename: string; data: Buffer; width?: number; height?: number }[]; mediaAssets: TemplateMediaAsset[] } | { kind: 'theme-only-fallback'; reason: string; name: string; theme: Theme; slideSize?: { cx: number; cy: number } }`
    - `export async function parseNativePptxTemplate(buf: Buffer, templateId: string): Promise<ParseNativeResult>`

- [ ] **Step 1: Install `@xmldom/xmldom` in `@pptw/server`**

Run (outside sandbox on Windows per pnpm rule): `pnpm --filter @pptw/server add @xmldom/xmldom`
Expected: `@xmldom/xmldom` added to `server/package.json` and `pnpm-lock.yaml`.

- [ ] **Step 2: Write failing tests in `server/test/pptxParser.test.ts`**

Build small programmatic OOXML `.pptx` zip fixtures using `JSZip` (plus guarded assertions) covering:
1. 3-slide 16:9 PPTX containing:
   - Slide 1 (cover): background solid/image, repeated corporate Logo `<p:pic>` across all 3 slides, main title `<p:sp>`, subtitle `<p:sp>`, gradient accent bar (`<a:gradFill>`), shadow (`<a:outerShdw>`), and footer text.
   - Slide 2 (workflow/cards): 3 rounded cards with dashed border (`<a:prstDash val="dash"/>`), connector (`<p:cxnSp>`), grouped shape (`<p:grpSp>` with `chOff`/`chExt`), and table (`<a:tbl>`).
   - Slide 3 (chart/closing): native column chart (`<c:chart>` pointing to `ppt/charts/chart1.xml` with categories `['Q1','Q2']` and series `[{ name: '实绩', values: [68, 96] }]`) + circular cropped image (`prstGeom prst="ellipse"`).
   Assertions:
   - `result.kind === 'native'`, `nativeSlides.length === 3`.
   - Every parsed element carries `ooxmlId` and `ooxmlOrigin`; grouped child has `"grpId/childId"` and transformed coordinates.
   - Repeated logo image across 3 slides is marked `locked: true` and excluded from `slots`.
   - Slide 1 archetype is `'cover'`, Slide 3 chart is parsed into `ChartElement` with exact categories & series values, ellipse image has `clipShape: 'ellipse'`, gradient/shadow/dash parsed accurately.
2. 0-slide `.potx` fixture → returns `{ kind: 'theme-only-fallback', reason: ... }`.
3. 4:3 `.pptx` fixture (`cx="9144000" cy="6858000"`) → throws clear error mentioning `16:9`.
4. XML containing `<!DOCTYPE foo [<!ENTITY xxe ...>]>` → throws security error.

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm --filter @pptw/server test -- server/test/pptxParser.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 4: Implement `server/src/templates/ooxmlUtils.ts`**

Implement safe DOM parsing (`@xmldom/xmldom` `DOMParser`/`XMLSerializer` with pre-check rejecting `<!DOCTYPE`/`<!ENTITY`), namespace-agnostic local-name traversal helpers, rels parsing, relative target normalization (`../media/image1.png` → `ppt/media/image1.png`), and DrawingML color resolution (`srgbClr`, `schemeClr`, `sysClr` with `lumMod`/`lumOff`/`tint`/`shade`/`alpha` transforms).

- [ ] **Step 5: Implement `server/src/templates/pptxParser.ts`**

Implement `parseNativePptxTemplate(buf, templateId)`:
- Validate zip via `assertZipSafe`, extract theme & `slideSize`, check `slideFiles.length === 0` → return `theme-only-fallback`, check `1.70 <= cx/cy <= 1.85` → throw actionable 16:9 error.
- Extract safe media (`png/jpg/jpeg/gif/webp/svg`) into `mediaFiles` + `mediaAssets` pointing to `/assets/tpl-${templateId}/${filename}` (dimensions via `imageSize`).
- Parse `slideMaster`/`slideLayout` backgrounds and non-placeholder fixed elements into `masterElements`.
- Parse each slide's `<p:bg>` and `<p:spTree>` (`sp`, `pic`, `cxnSp`, `graphicFrame` table/chart, recursive `grpSp`), computing `ooxmlId` and `ooxmlOrigin`.
- Run cross-slide repeated-element detection (same media file or identical short text at similar `(x, y)` on `>= 3` slides → mark as fixed logo/footer, `locked: true`, excluded from `slots`).
- Classify per-slide `archetype`, `name`, `description`, `repeatable`, and `slots` (assigning `slotId`, `role`, `maxChars`, and spatial `group`, filtering pure decorations/numbers/badges).

- [ ] **Step 6: Run parser tests to verify pass**

Run: `pnpm --filter @pptw/server test -- server/test/pptxParser.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add server/package.json pnpm-lock.yaml server/src/templates/ooxmlUtils.ts server/src/templates/pptxParser.ts server/test/pptxParser.test.ts
git commit -m "feat(server): add OOXML deep parser and slot/archetype classifier for native PPTX templates"
```

---

### Task 3: Template Registry, Reference-Safe Storage & Import/Preview/Download APIs

**Files:**
- Modify: `server/src/registry.ts`
- Modify: `server/src/db.ts`
- Modify: `server/src/routes.ts`
- Test: `server/test/nativeTemplateApi.test.ts`

**Interfaces:**
- Consumes: `parseNativePptxTemplate` (Task 2), `USER_TEMPLATE_DIR`, `ASSET_DIR` (`server/src/config.ts`).
- Produces:
  - `server/src/db.ts`: `Projects.isTemplateReferenced(templateId: string): boolean`
  - `server/src/registry.ts`:
    - Updated `TemplateSchema` supporting `kind`, `sourcePptx`, `slideSize`, `nativeSlides`, `mediaAssets`
    - `saveNativeTemplateFiles(id: string, pptxBuf: Buffer, mediaFiles: { filename: string; data: Buffer }[]): void`
    - `getNativeTemplatePptxPath(id: string): string | null`
    - `deleteUserTemplate(id: string, keepAssets?: boolean): 'deleted' | 'reverted' | 'not-found'`
  - `server/src/routes.ts`:
    - `POST /api/templates/import` (supports `mode: 'native' | 'theme-only'`, returns `{ ...template, importMode, notice? }`)
    - `GET /api/templates/:id/preview` (returns real `nativeSlides` deck for `native-pptx`)
    - `GET /api/templates/:id/source.pptx` (downloads `<id>.pptx`)
    - `POST /api/projects` with `blank: true` (clones native cover slide when native template selected)

- [ ] **Step 1: Write failing API tests in `server/test/nativeTemplateApi.test.ts`**

Using `buildApp()` from `server/src/index.ts` (following `server/test/api.test.ts` pattern):
1. Upload 3-slide 16:9 `.pptx` via `POST /api/templates/import` → returns `200`, `kind: 'native-pptx'`, `nativeSlides.length === 3`, `sourcePptx` set.
2. `GET /api/templates/:id/preview` → returns 3 real slides matching the uploaded `.pptx` (not the 10-slide `SAMPLE_OUTLINE`).
3. `GET /api/templates/:id/source.pptx` → returns `200` with PPTX content-type and identical byte length.
4. Extracted media URL `/assets/tpl-<id>/<file>` responds `200` with sandbox CSP header.
5. `POST /api/projects` with `{ blank: true, title: '空白测试', templateId }` → creates project with `deck.nativeTemplateId === templateId` and slide 0 cloned from `nativeSlides[0]` with `sourceSlideIndex === 0`.
6. `DELETE /api/templates/:id` while referenced by that project → removes template from `GET /api/templates`, YET `<id>.pptx` and `/assets/tpl-<id>/<file>` remain accessible (`200`). After deleting the project and cleaning up, unreferenced template deletion removes `<id>.pptx` and `storage/assets/tpl-<id>/`.
7. Upload 0-slide `.potx` → returns `200` with `importMode: 'theme-only'` and procedural fallback template.
8. Upload 4:3 `.pptx` in default `native` mode → returns `400` mentioning `16:9`; uploading same 4:3 file with `mode=theme-only` → returns `200`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @pptw/server test -- server/test/nativeTemplateApi.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `db.ts`, `registry.ts`, and `routes.ts` changes**

- `db.ts`: implement `Projects.isTemplateReferenced(templateId)` checking `projects` (`template_id = ? OR json_extract(deck_json, '$.nativeTemplateId') = ?`) and `versions` (`json_extract(deck_json, '$.nativeTemplateId') = ?`).
- `registry.ts`: extend `TemplateSchema` with optional native fields; add `saveNativeTemplateFiles` (writes `USER_TEMPLATE_DIR/<id>.pptx` and `ASSET_DIR/tpl-<id>/*`), `getNativeTemplatePptxPath(id)`, and update `deleteUserTemplate(id, keepAssets)` so when `!keepAssets` it removes `<id>.pptx` and `ASSET_DIR/tpl-<id>`.
- `routes.ts`: update `POST /api/templates/import`, `GET /api/templates/:id/preview`, `DELETE /api/templates/:id`, `POST /api/projects` (`blank: true`), and add `GET /api/templates/:id/source.pptx`.

- [ ] **Step 4: Run API tests and existing server tests**

Run: `pnpm --filter @pptw/server test`
Expected: PASS (all new + existing server tests pass).

- [ ] **Step 5: Commit**

```bash
git add server/src/db.ts server/src/registry.ts server/src/routes.ts server/test/nativeTemplateApi.test.ts
git commit -m "feat(server): support native PPTX template storage, preview, download, and reference-safe deletion"
```

---

### Task 4: OOXML Cloner & Delta Patcher Export Engine

**Files:**
- Create: `server/src/export/ooxmlPatcher.ts`
- Modify: `server/src/export/pptx.ts`
- Modify: `server/src/routes.ts`
- Test: `server/test/ooxmlPatcher.test.ts`

**Interfaces:**
- Consumes: `ooxmlUtils.ts` (Task 2), `getNativeTemplatePptxPath` / `getTemplate` (Task 3), `ExportOptions` (`server/src/export/pptx.ts`).
- Produces:
  - `server/src/export/ooxmlPatcher.ts`:
    - `export async function exportNativePptx(deck: Deck, sourcePptxBuf: Buffer, slideSize: { cx: number; cy: number }, opts: ExportOptions): Promise<Buffer>`
  - `server/src/export/pptx.ts`:
    - `export async function exportDeckPptx(deck: Deck, opts: ExportOptions & { getNativePptx?: (id: string) => Promise<{ buf: Buffer; slideSize: { cx: number; cy: number } } | null> }): Promise<{ buffer: Buffer; warning?: string }>`

- [ ] **Step 1: Write failing tests in `server/test/ooxmlPatcher.test.ts`**

Create a 3-slide source `.pptx` fixture (with shadow/gradient decorations, title textbox, image, table, and native chart), parse it into a `Deck`, apply a rich set of user edits, and export via `exportNativePptx`:
1. **Untouched element preservation**: A decorated shape whose `ooxmlOrigin` matches current properties has its `<p:sp>` XML (including `<a:gradFill>` and `<a:outerShdw>`) preserved verbatim in the exported slide.
2. **Text delta patch & XML escaping**: Editing title to `'A & B <核心> "方案"\n第二行'` replaces text via DOM nodes without breaking XML, preserves `<a:bodyPr>` and first-run `<a:rPr>` font/color, and updates `<a:rPr>` when `fontSize`/`bold`/`color` changed.
3. **Geometry delta patch**: Moving/resizing an element updates `<a:xfrm><a:off>` and `<a:ext>` in EMU accurately.
4. **Element deletion**: Removing an element from `slide.elements` removes its `<p:sp>`/`<p:pic>` from `<p:spTree>`.
5. **Image swap**: Changing an image `src` embeds the new image in `ppt/media/`, updates `.rels` + `[Content_Types].xml`, and updates `<a:blip r:embed>`.
6. **Duplicated chart slide + chart data edit**: Cloning slide 3 twice and editing chart values on only the first copy creates two independent `ppt/charts/chart*.xml` parts, updates `<c:strCache>`/`<c:numCache>` and strips `<c:externalData>` on the edited copy while leaving the unedited copy untouched.
7. **Free-added elements & free-added blank slide**: Adding a new `TextElement`, `ShapeElement`, `ImageElement`, and a new `Slide` without `sourceSlideIndex` produces valid OOXML `<p:sp>`/`<p:pic>` with non-colliding `cNvPr id`s and valid `presentation.xml` `<p:sldIdLst>` + `presentation.xml.rels` + `[Content_Types].xml` (assert every `rId` target exists in the zip and all XML parses cleanly with `parseXmlSafe`).
8. **Missing base package fallback**: `exportDeckPptx` with `getNativePptx` returning `null` falls back to `pptxgenjs` and returns non-empty `warning`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @pptw/server test -- server/test/ooxmlPatcher.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `server/src/export/ooxmlPatcher.ts`**

Implement the exact 4-step pipeline from Spec §6.5:
- Snapshot original slide XMLs, slide rels, chart parts, and layout paths from `sourcePptxBuf`.
- Clear stale `ppt/slides/slide*.xml`, `ppt/slides/_rels/*`, `ppt/notesSlides/*`.
- For each `slide` in `deck.slides`:
  - Case A (`sourceSlideIndex !== undefined`): clone source slide XML + rels, deduplicate chart parts when reused, diff `<p:spTree>` nodes by `ooxmlId` against `slide.elements` (untouched = keep untouched; deleted = remove; modified text/geom/fill/stroke/image/table/chart = targeted DOM patch), append free-added elements without `ooxmlId` using `maxId + 1`, apply slide background/notes/`showMaster` (`showMasterSp="0"`).
  - Case B (`sourceSlideIndex === undefined`): instantiate minimal blank slide referencing template's blank/last `slideLayout`, write all elements as standard OOXML nodes.
- Rebuild `ppt/presentation.xml` `<p:sldIdLst>`, `ppt/_rels/presentation.xml.rels`, and `[Content_Types].xml` overrides & media defaults.

- [ ] **Step 4: Wire `exportDeckPptx` in `server/src/export/pptx.ts` and `server/src/routes.ts`**

- Update `GET /api/projects/:id/export.pptx` and `POST /api/projects/:id/check?render=1` (and `runner.ts` `render_check`) to call `exportDeckPptx`; when `warning` is present on `/export.pptx`, set response header `X-PPTW-Export-Warning: encodeURIComponent(warning)`.

- [ ] **Step 5: Run patcher and full server tests**

Run: `pnpm --filter @pptw/server test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add server/src/export/ooxmlPatcher.ts server/src/export/pptx.ts server/src/routes.ts server/src/gen/runner.ts server/test/ooxmlPatcher.test.ts
git commit -m "feat(server): implement OOXML cloner and delta-patcher export engine"
```

---

### Task 5: Template-Aware AI Generation, Slot Filling & Native-Aware Workbench AI Edit

**Files:**
- Create: `server/src/gen/nativeFill.ts`
- Modify: `server/src/gen/runner.ts`
- Modify: `server/src/ai/edit.ts`
- Modify: `server/src/ai/offlineEdit.ts`
- Test: `server/test/nativeGen.test.ts`

**Interfaces:**
- Consumes: `NativeTemplateSlide`, `TemplateSlot` (Task 1), `chatJson` (`server/src/llm.ts`), `getTemplate` (`server/src/registry.ts`).
- Produces:
  - `server/src/gen/nativeFill.ts`:
    - `export function formatNativeCatalog(template: Template): string`
    - `export function matchTemplateSlide(template: Template, slide: SlideContent, usedCounts: Map<number, number>): number`
    - `export async function fillSingleNativeSlide(template: Template, slideIndex: number, content: SlideContent, opts: { llm: LlmClient | null; refsText?: string; imageUrl?: string; deckTitle: string }): Promise<Slide>`
    - `export async function fillNativeDeck(template: Template, outline: Outline, opts: { projectId: string; llm: LlmClient | null; refs: { name: string; text: string }[]; images: string[] }): Promise<Deck>`

- [ ] **Step 1: Write failing tests in `server/test/nativeGen.test.ts`**

1. **Offline generation with native template**: `fillNativeDeck` with `llm: null` and a 3-slide native template + 4-slide outline picks matching `sourceSlideIndex` for every page, sets `deck.nativeTemplateId`, populates title/subtitle/bullets/items into slots, and leaves **zero** original sample placeholder text (`sampleText`) in any slot (unused slots are cleared).
2. **Mocked LLM generation**: `fillNativeDeck` with a mocked `LlmClient` returning valid `{ slots: { ... } }` fills every slot with LLM output and runs concurrently without losing slide order.
3. **`runner.ts` outline + generate integration**: Running Phase A (`outline`) with a native `templateId` includes `templateSlideIndex` in the prompt/output; Phase B (`generate`) produces a native `Deck` with `nativeTemplateId` and preserved `ooxmlId`s.
4. **Workbench AI `edit.ts`**:
   - On a native deck, `proposeEdit` with `relayout_slide` / `insert_slide` selects and fills a native template slide (setting `sourceSlideIndex`).
   - `applyTemplateOps` switching from a native deck to a procedural template clears `nativeTemplateId`, `sourceTemplateId`, `sourceSlideIndex`, `ooxmlId`, `ooxmlOrigin`, `slotId`.
   - `applyTemplateOps` attempting to switch *into* a `native-pptx` template throws a clear user-facing error (`原生 PPTX 模板请在新建项目向导中选用`).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @pptw/server test -- server/test/nativeGen.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `server/src/gen/nativeFill.ts`**

- `formatNativeCatalog`: concise per-page listing (`templateSlideIndex`, `archetype`, `name`, `description`, slot roles & `maxChars`).
- `matchTemplateSlide`: maps `cover`→cover, `closing`→closing, `agenda`→toc, `section`→section, `table`→table, `kpi`→chart/kpi, `process`→workflow, `two-column`→comparison, `image-text`→image-text, `cards`/`bullets`→cards/architecture/general, preferring lower `usedCounts` to maximize template variety.
- `fillSingleNativeSlide`: deep-clones `template.nativeSlides[slideIndex].slide` with fresh `id`s, preserves `sourceTemplateId`/`sourceSlideIndex`/`ooxmlId`/`ooxmlOrigin`; with `llm`, calls `chatJson` with strict slot schema (`slots` + optional `charts` + `notes`); without `llm`, deterministically distributes `title`/`subtitle`/`meta`/`bullets`/`items` across slots by role and clears leftover unmapped text slots so zero sample placeholders remain.
- `fillNativeDeck`: runs `fillSingleNativeSlide` across outline slides with concurrency limit `3`, assigning user uploaded images to content image slots.

- [ ] **Step 4: Wire `runner.ts`, `ai/edit.ts`, and `ai/offlineEdit.ts`**

- `runner.ts`: allow optional `templateSlideIndex: z.number().int().min(0).optional()` in `SlideContentSchema`; inject `formatNativeCatalog` in `outline` when `brief.templateId` is native; in `generate`, call `fillNativeDeck` when `st.template.kind === 'native-pptx'`.
- `ai/edit.ts` & `ai/offlineEdit.ts`: update `scopeText` to include `formatNativeCatalog` when `deck.nativeTemplateId` is set; update `expandOps` (async or pre-filled) so `relayout_slide` / `insert_slide` use `fillSingleNativeSlide` on native decks; guard `applyTemplateOps` when target is native and strip native metadata when switching away from native.

- [ ] **Step 5: Run tests**

Run: `pnpm --filter @pptw/server test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add server/src/gen/nativeFill.ts server/src/gen/runner.ts server/src/ai/edit.ts server/src/ai/offlineEdit.ts server/test/nativeGen.test.ts
git commit -m "feat(server): add template-aware AI slide selection, slot filling, and native edit support"
```

---

### Task 6: High-Fidelity Web Renderer (`SlideView.tsx`)

**Files:**
- Modify: `web/src/render/SlideView.tsx`

**Interfaces:**
- Consumes: Extended `Slide`, `ShapeElement`, `ImageElement`, `ChartElement`, `GradientFill`, `ShadowSpec` from `@pptw/core` (Task 1).
- Produces: Enhanced `SlideView` rendering `masterElements`, background gradients, shape linear gradients, shadows, dashed strokes, connectors with arrowheads, circular/rounded image clipping, and pure-SVG `ChartView`.

- [ ] **Step 1: Upgrade `ShapeView` and `ImageView` in `web/src/render/SlideView.tsx`**

- Add SVG `<defs><linearGradient>` for `el.gradient` (converting OOXML clockwise angle to SVG `x1/y1/x2/y2`).
- Apply `filter: drop-shadow(...)` when `el.shadow` is set.
- Apply `strokeDasharray` for `el.stroke?.dash` (`'dash'`: `'6 4'`, `'dot'`: `'2 3'`, `'dashDot'`: `'6 3 2 3'`).
- Render `shape === 'connector'` with SVG `<line>`/`<polyline>` and optional arrow `<marker>`.
- Apply `borderRadius: '50%'` for `el.clipShape === 'ellipse'` and `'12px'` for `'roundRect'` in `ImageView`.

- [ ] **Step 2: Add pure-SVG `ChartView` and `slide.masterElements` layer in `web/src/render/SlideView.tsx`**

- Implement `ChartView` rendering `column`, `bar`, `line`, and `pie` charts using clean pure SVG (title, legend, gridlines, category labels, series bars/lines/slices using resolved theme/series colors).
- In `SlideView`, render `slide.background?.gradient` via CSS `linear-gradient(...)` and render `slide.masterElements` (non-interactive `pointerEvents: 'none'`) beneath `slide.elements` when `slide.showMaster !== false`.

- [ ] **Step 3: Verify `@pptw/web` typecheck and build**

Run: `pnpm --filter @pptw/web typecheck` and `pnpm --filter @pptw/web build`
Expected: PASS (0 errors).

- [ ] **Step 4: Commit**

```bash
git add web/src/render/SlideView.tsx
git commit -m "feat(web): render native PPTX gradients, shadows, dashes, connectors, clipped images, and SVG charts"
```

---

### Task 7: Template Center, Outline Picker & Workbench Free-Editing UI

**Files:**
- Modify: `web/src/api.ts`
- Modify: `web/src/pages/Templates.tsx`
- Modify: `web/src/pages/NewProject.tsx`
- Modify: `web/src/editor/factory.ts`
- Modify: `web/src/editor/SlideList.tsx`
- Modify: `web/src/editor/Inspector.tsx`
- Modify: `web/src/editor/Workbench.tsx`

**Interfaces:**
- Consumes: API endpoints from Task 3 & Task 4 (`POST /api/templates/import`, `GET /api/templates/:id/source.pptx`, `GET /api/projects/:id/export.pptx` with `X-PPTW-Export-Warning`), `SlideView` from Task 6.
- Produces: Complete end-to-end UI for importing/previewing native templates, picking template pages in outline & workbench, editing charts/media/locks, and blob-downloading exports with warning toast.

- [ ] **Step 1: Update `web/src/api.ts`**

- Update `importTemplate(file, opts: { name?: string; baseTemplateId?: string; mode?: 'native' | 'theme-only' })` to send `mode` and return `Template & { importMode?: string; notice?: string }`.
- Add `templateSourceUrl(id: string)` returning `/api/templates/${id}/source.pptx`.
- Add `exportProjectPptx(id: string): Promise<{ blob: Blob; filename: string; warning?: string }>` using `fetch` with `headers(false)`, reading `X-PPTW-Export-Warning` (`decodeURIComponent`) and `content-disposition`.

- [ ] **Step 2: Update `web/src/pages/Templates.tsx`**

- `ImportModal`: default to `mode = 'native'` (native full-package import) with a collapsible/secondary toggle for `theme-only` (legacy配色+字体模式); surface `res.notice` via `toast(...)` when 0-slide `.potx` falls back.
- Template cards: show `<span className="tag brand">原生 PPTX · {t.nativeSlides?.length ?? 0} 页</span>` badge for `t.kind === 'native-pptx'`.
- `TemplateDetail`: for `native-pptx` templates:
  - Right panel: render all real `nativeSlides` thumbnails with `archetype` tag + slot count badge (`{s.slots.length} 个槽位`), plus a collapsible/tabbed 「模板素材库 ({t.mediaAssets?.length ?? 0})」 grid showing extracted images.
  - Left panel: render theme colors & fonts as read-only reference swatches with clear caption ("底包配色由原 PPTX 定义，导出保留原 theme1.xml"); hide procedural `TemplateStyle` dropdowns.
  - Footer: replace「导出 JSON」/「另存为新模板」with「下载原 PPTX 底包」link to `api.templateSourceUrl(t.id)`.

- [ ] **Step 3: Update `web/src/pages/NewProject.tsx`**

- When selected template has `kind === 'native-pptx'` and `nativeSlides?.length`, show a per-slide dropdown in `OutlineEditor` letting the user inspect/change `s.templateSlideIndex` (showing `第 N 页 · {ns.name} [{ns.archetype}]`).

- [ ] **Step 4: Update `web/src/editor/factory.ts` and `web/src/editor/SlideList.tsx`**

- `factory.ts`:
  - Update `cloneElement(el)` to strip `ooxmlId`, `ooxmlOrigin`, and `slotId` (`const { ooxmlId: _o, ooxmlOrigin: _orig, slotId: _s, ...rest } = structuredClone(el)`).
  - Add `newNativeSlide(t: Template, slideIndex: number): Slide` cloning `t.nativeSlides![slideIndex].slide` with fresh `slide.id` and `element.id`s while preserving `sourceTemplateId`, `sourceSlideIndex`, `ooxmlId`, `ooxmlOrigin`.
  - Fix `newShape` name mapping for `'connector'` and `'custom'`.
- `SlideList.tsx`:
  - When `template?.kind === 'native-pptx' && template.nativeSlides?.length`, "+ 新增页面" popover shows two tabs: **「原模板页」** (default, listing every native slide with mini thumbnail + name) and **「内置版式」** (existing `LAYOUT_IDS`).

- [ ] **Step 5: Update `web/src/editor/Inspector.tsx` and `web/src/editor/Workbench.tsx`**

- `Inspector.tsx`:
  - Add `ChartElement` editor section (editable title, comma-separated categories, per-series name & numeric values).
  - For `ImageElement` when `template?.mediaAssets?.length`, add a 「从模板素材库选用」 thumbnail picker.
  - Ensure lock/unlock toggle (`el.locked`) is always accessible for any selected element so users can unlock template decorations for free editing.
  - When `deck.nativeTemplateId` is set: hide global `deck.theme` color/font override controls in page-level inspector, and disable/label native templates as "新建时选用" in the "套用模板" switcher.
- `Workbench.tsx`:
  - Update `exportPptx` to call `api.exportProjectPptx(projectId)`, trigger `URL.createObjectURL(blob)` download, and call `toast(warning)` if `warning` is present.

- [ ] **Step 6: Verify `@pptw/web` typecheck and production build**

Run: `pnpm --filter @pptw/web typecheck` and `pnpm --filter @pptw/web build`
Expected: PASS (0 errors).

- [ ] **Step 7: Commit**

```bash
git add web/src/api.ts web/src/pages/Templates.tsx web/src/pages/NewProject.tsx web/src/editor/factory.ts web/src/editor/SlideList.tsx web/src/editor/Inspector.tsx web/src/editor/Workbench.tsx
git commit -m "feat(web): add native PPTX template UI, outline page picker, chart/media inspector, and blob export"
```

---

### Task 8: Real-Template End-to-End Roundtrip Verification & Final Polish

**Files:**
- Create: `server/test/realTemplateRoundtrip.test.ts`

**Interfaces:**
- Consumes: All modules from Tasks 1–7.
- Produces: Automated roundtrip verification test exercising the two real user templates (skipped cleanly if external files don't exist in CI, executed in full on this machine).

- [ ] **Step 1: Write `server/test/realTemplateRoundtrip.test.ts`**

For both `d:\Work\SKILLS\入选模板\项目介绍通用模板_蓝白简约科技风.pptx` (15 slides) and `d:\Work\SKILLS\入选模板\项目介绍通用模板_翡翠磨砂科技风.pptx` (16 slides) (guarded by `fs.existsSync`):
1. Parse with `parseNativePptxTemplate`: assert exact slide counts (15 and 16), non-empty `mediaFiles`, non-empty `slots`, cover/closing archetypes identified, zero throws.
2. Generate deck via `fillNativeDeck` (offline mode): assert all slides carry `sourceSlideIndex`, zero template placeholder `sampleText` remains in filled slots.
3. Apply simulated free edits: update text (with `& < >`), move a shape, delete a shape, add a new free text element + shape element, duplicate a slide, reorder slides.
4. Export via `exportNativePptx`: assert exported `.pptx` opens in `JSZip`, every XML file parses cleanly, every `rId` in `presentation.xml.rels` and `slide*.xml.rels` points to an existing zip entry, `<p:sldIdLst>` count equals `deck.slides.length`, untouched shapes retain their `<a:effectLst>`/`<p:pic>`, edited text & new elements appear in target slide XML.

- [ ] **Step 2: Run full test suite, typecheck, and build**

Run:
1. `pnpm -r typecheck`
2. `pnpm -r test`
3. `pnpm build`
4. Optional: verify exported `.pptx` loads cleanly via `python -c "from pptx import Presentation; ..."` if `python-pptx` is installed.
Expected: All commands exit 0 with 0 failures.

- [ ] **Step 3: Commit**

```bash
git add server/test/realTemplateRoundtrip.test.ts
git commit -m "test(server): add real-template native PPTX roundtrip verification"
```
