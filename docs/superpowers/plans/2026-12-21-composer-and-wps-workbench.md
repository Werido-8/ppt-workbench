# Smart Agent Home Composer & WPS-Grade Workbench Implementation Plan

> **For agentic workers:** Execute Phase 1 first, verify typecheck/build, then execute Phase 2 (Core + Export + Workbench UI) using TDD and run full verification before completion.

**Goal:** Upgrade PPT Workbench in two clean phases: (1) an Agent-style smart Home composer (`@` template picker, `/` slash commands, `+` menu, direct file attachments, context pills) with a theme-aware Home-only snowfall + snowdrift cap animation; (2) a WPS/Office-grade editing workbench (5-tab compact Ribbon with Format Painter, Slide/Outline toggle + hover quick actions, floating element action rail, draggable resizable speaker notes + zoom status bar, WPS Object Inspector) with 1:1 PPTX export fidelity across both OOXML Patcher and pptxgenjs engines.

---

## Phase 1: Agent-Style Smart Home Composer + Home-Only Snowfall

### Files
- Create: `web/src/components/SnowEffect.tsx`
- Modify: `web/src/pages/Home.tsx`
- Modify: `web/src/pages/NewProject.tsx`
- Modify: `web/src/styles.css`

### Tasks
1. **Create `SnowEffect.tsx`**:
   - Pure Canvas 2D snowfall scoped inside `.home-hero` (`pointer-events: none`), respecting `prefers-reduced-motion` and tab visibility (`document.hidden`).
   - Export `SnowCap` SVG snowdrift component mounted cleanly atop `.composer` (negative top offset, pointer-events none, theme-aware fill/stroke for `swiss`, `obsidian`, `atelier`).
2. **Upgrade `Home.tsx` Smart Composer**:
   - `@` trigger detection in textarea → floating template picker popover (native PPTX badged first + built-in templates, search filter, mini theme color swatch/badge, keyboard `↑`/`↓`/`Enter`/`Esc`).
   - `/` trigger detection → floating slash command menu (`/上传参考文档`, `/选择母版`, `/汇报场景`, `/设置页数`, `/新建空白演示`, `/填充示例主题`).
   - Bottom-left `+` button menu + drag-and-drop file attachment onto composer + removable context pills (`@模板`, `场景`, `页数`, attached local files).
   - Snowflake toggle button in composer bar persisted in `localStorage['pptw:snow']`.
   - Submit (`生成大纲` / `⌘↵`): if files are attached, creates project via `api.createProject`, uploads files via `api.uploadFiles`, and navigates to `/new/${id}`; otherwise passes structured draft brief via `sessionStorage['pptw:draftBrief']` to `/new`.
3. **Update `NewProject.tsx`**:
   - Hydrate `brief` (`topic`, `templateId`, `scenario`, `pageCount`) from `sessionStorage['pptw:draftBrief']` (with fallback to legacy `pptw:draftTopic`).
4. **Add Phase 1 CSS in `web/src/styles.css`**:
   - `.home-hero` relative positioning & snowfall layer, `.composer-snowcap`, `.composer-pills`, `.composer-popover`, `.composer-plus`, drag-over ring.

---

## Phase 2: Core Model + 1:1 PPTX Export + WPS Workbench UX

### Files
- Modify: `packages/core/src/model.ts`, `patch.ts`, `validate.ts`, `test/core.test.ts`
- Modify: `server/src/templates/pptxParser.ts`
- Modify: `server/src/export/ooxmlPatcher.ts`, `server/src/export/pptx.ts`
- Create: `server/test/wpsExportParity.test.ts`
- Modify: `web/src/render/SlideView.tsx`
- Modify: `web/src/editor/factory.ts`, `store.ts`
- Create: `web/src/editor/Ribbon.tsx`
- Modify: `web/src/editor/SlideList.tsx`, `Canvas.tsx`, `Inspector.tsx`, `Workbench.tsx`, `AiPanel.tsx`, `styles.css`

### Tasks
1. **Core Model, Patch & Validation (TDD)**:
   - Add `TransitionType`, `SlideTransition`, `TextPadding`; add `Slide.transition`, `TextElement.padding`, `ShapeElement.padding`; extend `OoxmlOrigin`.
   - Add `reorder_element` PatchOp and `transition` support in `update_slide` (`SLIDE_SET_KEYS`, `checkScope`, `applyPatch`).
   - Validate `transition` and `padding` in `validate.ts`.
   - Add unit tests in `packages/core/test/core.test.ts`.
2. **1:1 PPTX Export Parity (TDD)**:
   - Update `pptxParser.ts` to record `bodyPr` insets (`padding`), `valign`, `lineHeight`, `paraSpace`, `bullets`, `gradientHash`, `shadowHash` in `OoxmlOrigin` and parse `<p:transition>`.
   - Update `ooxmlPatcher.ts`:
     - Write `<a:gradFill>` (`patchGradientFill`), `<a:outerShdw>` (`patchShadow`), `<a:bodyPr>` insets + `anchor`, `<a:pPr>` `lnSpc`/`spcAft`/`buChar` in strict OOXML child sequence.
     - Sync `<p:spTree>` child z-order to `slide.elements` order when reordered.
     - Emit `<p:transition>` in strict `<p:sld>` sequence (after `cSld`/`clrMapOvr`, before `timing`/`extLst`).
   - Update `pptx.ts`:
     - Export `padding` (`margin`), `stroke.dash` (`dashType`), `shadow` (`outer` shadow) via pptxgenjs.
     - Add lightweight JSZip post-pass on pptxgenjs buffer for `<p:transition>` and shape `<a:gradFill>` so built-in decks also achieve 1:1 WPS/PowerPoint fidelity.
   - Add `server/test/wpsExportParity.test.ts` verifying both native OOXML and pptxgenjs export paths for transitions, gradients, shadows, bodyPr padding, z-order, and multi-line speaker notes.
3. **Renderer & Editor State**:
   - Render `el.padding` in `SlideView.tsx` (`TextView` & `ShapeView`).
   - Add `newChart(kind)` and `newTable(rows, cols)` to `factory.ts`.
   - Add `zoom`, `formatBrush`, `notesOpen`, `notesHeight`, and `aiTrigger` helper state in `store.ts`.
4. **WPS-Grade Workbench Components**:
   - Create `Ribbon.tsx` (5 tabs: `开始`, `插入`, `设计`, `切换`, `审阅`; Format Painter, typography, paragraph, arrange/distribute, shape/table-grid/chart/media pickers, slide transitions + Apply to All).
   - Upgrade `SlideList.tsx`: `幻灯片 | 大纲` toggle, hover quick divider bar (`▶ 放映`, `✦ AI 优化本页`, `+ 插入新页`), inline outline editor.
   - Upgrade `Canvas.tsx`: zoom scaling, Format Painter click apply, rotation handle, floating vertical quick-action rail beside selected element.
   - Upgrade `Workbench.tsx`: integrate `Ribbon`, draggable resizable bottom speaker notes drawer (`ns-resize`), bottom status bar (page count, notes toggle, zoom slider), and CSS transition playback in fullscreen `Present` mode.
   - Upgrade `Inspector.tsx`: WPS `形状选项 | 文本选项` segmented tabs + collapsible accordions (`填充与线条` with solid/gradient/opacity/dash, `效果` with shadow presets & sliders, `大小与属性` with `cm`/`px` + aspect ratio lock + rotation, `文本框` with valign + 4-way padding + lineHeight/paraSpace/bullets).
5. **Verification**:
   - Run `pnpm -r typecheck`, `pnpm --filter @pptw/core test`, `@pptw/server` Vitest suites, `pnpm build`, and live dev server health check.
