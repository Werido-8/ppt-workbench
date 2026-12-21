# 原生 PPTX 模板底包复用与自由排版（方案 C）设计文档

- **日期**：2026-12-21
- **状态**：待评审确认
- **适用仓库**：`ppt-workbench`（`@pptw/core`、`@pptw/server`、`@pptw/web`）

---

## 1. 背景与核心诉求（Intent & Why）

当前平台的 `.pptx/.potx` 模板导入（`server/src/templates/pptxTheme.ts`）仅解析 `ppt/theme/theme1.xml` 中的 8 个主题色和 2 个字体名，随后将其套壳到内置的「企业商务」规则版式上。这导致企业精心设计的 PPTX 模板在导入后，其 3D 流体背景图、电路底纹、企业 Logo、圆角渐变卡片、毛玻璃投影、虚线装饰、复杂架构图、多步流程图、原生图表等视觉资产全部丢失。

用户的核心诉求是：
1. **让 AI 最大程度复用原 PPTX 模板**：导入真实企业 `.pptx` 模板后，AI 能看懂原模板的每一页版式结构和可替换槽位，按汇报内容挑选并复用最匹配的模板页面，填入贴合字数预算的真实内容。
2. **导出近乎 100% 保留原模板视觉质感**：导出 `.pptx` 时直接基于原始 `.pptx` 底包做 XML 克隆与差量回写，原封不动保留未改动元素的 3D 图、渐变、阴影、虚线、连接线、图表与母版样式。
3. **工作台保留自由排版能力**：生成完成后，在网页三栏工作台里不仅能改文字、换图片、改图表/表格、做局部 AI 精改，还能自由拖移/缩放/删除原模板元素、插入新元素或新增页面，且这些改动都能正确写回最终导出的 `.pptx`。

---

## 2. 目标、非目标与反目标

### 2.1 目标（Goals）
- **原生底包导入**：上传 `.pptx` 后保留原文件为底包，提取全部媒体图，并逐页解析出真实页面原型、元素 `ooxmlId` 锚点、页面角色与可编辑内容槽位清单。
- **模板中心真实预览**：打开导入的原生 PPTX 模板时，直接渲染原模板真实的 N 页（而非 10 页固定的商务示例），并展示每页识别出的角色和内容槽位数。
- **模板感知的 AI 选页与填槽**：大纲与生成链路自动读取原生模板的「页面目录与槽位容量」，由 AI 为整份汇报编排最匹配的模板页序列（支持同一版式页多次复用、跳过不需要的页），并为各槽位生成符合字数预算的内容；无密钥的离线规则模式也能完成确定性选页与填槽。
- **工作台高保真近似渲染 + 自由排版**：升级 `SlideView` 支持背景图、线性渐变、阴影、虚线边框、连接线与图表展示；所有元素可自由选中、移动、缩放、双击编辑、删除、复制、新增与局部 AI 修改。
- **OOXML 克隆与差量导出（零外部二进制依赖）**：纯 Node.js（`jszip`）基于原 `.pptx` 底包克隆选中的页面并差量写回修改：未改动原元素一字节不动；改动元素精准更新文本/图片/表格/图表/坐标/样式；自由新增元素与页面以合法 OOXML 节点写入。
- **完全向后兼容**：现有内置模板（`business` 等）、JSON 导入模板、旧项目与现有单元测试不受影响。

### 2.2 非目标（Non-Goals）
- **一期不做完整 PowerPoint 特效引擎复刻**：网页端不追求像素级复刻 3D 旋转、艺术字变形、SmartArt、动画切换、音视频嵌入等专有效果（但在导出 PPTX 中，只要对应节点未删除，原 XML 会原样保留）。
- **一期不强依赖 LibreOffice / PowerPoint COM**：整个导入、预览、生成、编辑、导出主链路必须在没有 `soffice` / `pdftoppm` 的机器上开箱即用；如环境安装了 LibreOffice，现有“渲染对照”功能继续可用。
- **一期不提供复杂图表样式编辑器**：支持识别原生图表、网页展示图表柱/折/饼近似预览与数据摘要；未修改的图表连同原内嵌 `.xlsx` 一字节不动保留；修改了图表数值时，一期只更新 `chartN.xml` 的 `<c:strCache>`/`<c:numCache>` 并移除过期 `<c:externalData>`（防止 PowerPoint 用旧缓存覆盖新数据），不做复杂 SpreadsheetML `.xlsx` 二进制重写，也不做图表类型切换或复杂坐标轴样式编辑。
- **一期仅支持 16:9 宽屏原生底包**：支持所有 16:9 变体（如 `13.333×7.5"` 与 `10×5.625"`，宽高比 `1.70～1.85` 之间按实际 `slideSize` 等比映射并在导出时精确还原 EMU）；若上传 4:3 等非 16:9 文件，导入时提示不支持原生模式并引导改用“仅提取主题色与字体”模式，避免全局重构 `SLIDE_W = 1280 / SLIDE_H = 720` 坐标契约。

### 2.3 反目标（Anti-Goals：即便技术跑通也算失败的情况）
- **导出文件在 PowerPoint / WPS 中报“文件已损坏，需要修复”**：任何关系 ID（`rId`）冲突、`[Content_Types].xml` 漏注册、`sldIdLst` ID 重复、XML 未转义字符导致 PowerPoint 弹窗修复均视为严重缺陷。
- **导入原模板后视觉退化回纯色方块，或 AI 填槽把固定 Logo / 页脚 / 装饰编号破坏**：装饰元素与固定企业信息必须自动识别并在默认填槽时保护。
- **把现有内置模板的生成/编辑/导出回归搞坏**。

---

## 3. 约束条件与真实样本洞察

对用户提供的两份真实企业模板实测解析结果：
- `项目介绍通用模板_蓝白简约科技风.pptx`：15 页、10 张媒体图、1 母版、11 版式、0 图表；每页 3～72 个顶层 `<p:sp>` / `<p:pic>`，含 `<p:bg>` 背景、`effectLst` 阴影。
- `项目介绍通用模板_翡翠磨砂科技风.pptx`：16 页、44 张媒体图、1 母版、4 版式、0 图表；每页 6～105 个顶层 `<p:sp>` / `<p:pic>` / `<p:cxnSp>`，含 `prstDash` 虚线、`effectLst` 阴影与连接线。
- 另有同类模板（如 `01_蓝白科技_3D数字风_V3.pptx`）包含 `gradFill` 渐变填充与原生柱状图 `<c:chart>`。

关键技术约束：
1. **坐标系一致**：标准 16:9 PPTX 为 `12192000 × 6858000` EMU，与当前 `Deck` 的 `1280 × 720 px` 精确满足 `1 px = 9525 EMU`；非 16:9 页面按 `slideSize` 等比缩放映射并在导出时还原。
2. **环境约束**：运行环境为 Node.js `>=22.5`、无 LibreOffice、无新增重型原生二进制依赖。需注意现有 `package.json` 依赖清单中已有 `jszip` 与 `zod`；解析/修改 OOXML 可纯用轻量 XML 工具（如新增零原生依赖的 `fast-xml-parser` 或轻量 DOM/XML 辅助层，推荐引入纯 JS 的 `@xmldom/xmldom` 做节点级保真修改，避免正则改写破坏命名空间与属性顺序）。
3. **安全约束**：延续现有 `assertZipSafe`（防 Zip 炸弹）、禁止外部图片 URL（`isAllowedImageSrc`）、静态资源沙箱 CSP 响应头、防止 XML 实体注入（拒绝含 `<!DOCTYPE` / `<!ENTITY` 的 XML）。

---

## 4. 方案对比与选型（Approaches）

| 方案 | 核心机制 | 优点 | 缺点与取舍 |
|---|---|---|---|
| **方案 1（选定）：原 PPTX 底包 + 双向绑定画布 + OOXML 差量回写** | 保存原 `.pptx`，逐页解析带 `ooxmlId` 锚点的原型；AI 基于真实页面目录选页填槽；工作台自由编辑；导出时基于原 `.pptx` 克隆页面并差量回写 XML | 同时满足 AI 最大化复用、100% 导出保真、完整自由排版、零 LibreOffice 硬依赖，且兼容现有内置模板 | 需新建 OOXML 解析器、差量导出器，并扩展前端渲染支持渐变/阴影/虚线/连接线/图表 |
| **方案 2：纯槽位填表 + OOXML 导出** | 仅提取文本/图片槽位做表单替换，不将图形上画布 | 实现较简单 | 放弃自由排版；在无 LibreOffice 环境下网页端无法直观预览页面 |
| **方案 3：全量转 JSON + `pptxgenjs` 重绘导出** | 丢弃原 `.pptx`，元素全部转成扩展 JSON 后用 `pptxgenjs` 重绘 | 前后端模型单一 | `pptxgenjs` 无法无损还原自定义几何路径、复杂渐变/阴影、连接线与原生图表，违背方案 C 初衷 |

**结论**：采用 **方案 1**，由用户授权由本设计定型。

---

## 5. 核心数据模型与存储设计

### 5.1 存储目录布局
复用现有 `PPTW_STORAGE_DIR` 下的目录结构与 `/assets/` 静态托管安全边界：
- 原生模板 JSON：`storage/templates/<tplId>.json`（与现有 `USER_TEMPLATE_DIR` 一致）
- 原生模板底包文件：`storage/templates/<tplId>.pptx`（二进制原文件，导出时只读读取）
- 原生模板提取的媒体资源：`storage/assets/tpl-<tplId>/<mediaFile>`
  - 访问 URL：`/assets/tpl-<tplId>/<mediaFile>`
  - **复用现有安全链路**：自动享有 `fastifyStatic` 的沙箱 CSP 头与 `PPTW_ACCESS_TOKEN` 鉴权。
  - **校验器扩展**（`packages/core/src/validate.ts`）：`isAllowedImageSrc(src, projectId)` 允许 `/assets/tpl-<tplId>/<file>`（共享只读模板素材）以及 `/assets/<projectId>/<file>`（本项目上传素材）。
  - **清理与引用保护机制**：删除自定义原生模板 `deleteUserTemplate(id)` 时，先检查 SQLite `projects` 表（含 `versions`）是否仍有项目引用该模板：
    - 若**无引用**：同步彻底删除 `<id>.json`、`<id>.pptx` 及 `storage/assets/tpl-<id>/`；
    - 若**仍有项目引用**：仅删除 `<id>.json`（从模板库隐藏，不可再用于新建），**保留 `<id>.pptx` 底包与 `storage/assets/tpl-<id>/` 媒体目录**，确保已有项目的预览与 OOXML 导出永不断图、不降级。
  - **模板详情操作适配**：对 `native-pptx` 模板，隐藏不完整的“另存为新模板”和“导出 JSON”按钮，改为提供「下载原 PPTX 底包」（`GET /api/templates/:id/source.pptx`）。

### 5.2 `packages/core` 数据模型扩展（完全向后兼容，全部为可选字段）

1. **`BaseElement` 扩展**（`packages/core/src/model.ts`）：
   - `ooxmlId?: string`：绑定原 PPTX 页面中 `<p:cNvPr id="...">`（若在 `<p:grpSp>` 内则为路径 `"grpId/childId"`）。存在该字段表示源于原模板元素；不存在表示用户在工作台自由新增的元素。
   - `ooxmlOrigin?: { x: number; y: number; w: number; h: number; rotation?: number; text?: string; src?: string; styleHash?: string }`（或导出时直接与模板原型比对）：用于在导出时判定“该元素是否被用户改动过”，**未改动则原 XML 一字节不动**！
   - `slotId?: string`：内容槽位唯一标识（如 `s1_t1`、`s1_img1`），仅标记为可替换内容槽位的元素携带。
   - `maxChars?: number`：根据原文本框尺寸、字号和示例文案推算的建议最大字符数，供 AI 填槽与溢出检查使用。

2. **视觉样式增强**（`packages/core/src/model.ts`）：
   - `GradientFill`：`{ type: 'linear'; angle: number; stops: { pos: number; color: ColorRef; opacity?: number }[] }`，挂载到 `ShapeElement.gradient` 与 `Slide.background.gradient`。
   - `ShadowSpec`：`{ color: ColorRef; opacity: number; blur: number; offsetX: number; offsetY: number }`，挂载到 `ShapeElement.shadow` / `ImageElement.shadow`。
   - `ShapeElement.stroke.dash?: 'solid' | 'dash' | 'dot' | 'dashDot'`（支持虚线圆/虚线框）。
   - `ShapeKind` 扩展：新增 `'connector'`（连接线，可带起止箭头 `headEnd`/`tailEnd` 及折线/直线路径 `points`）与 `'custom'`（无法用标准几何表达的复杂矢量，网页用简化框或 SVG `pathData` 渲染，导出时保留原 XML）。
   - `ImageElement.clipShape?: 'rect' | 'ellipse' | 'roundRect'`（如第 5 页圆形蒙版图）。
   - **新增元素类型 `ChartElement`（`type: 'chart'`）**：
     ```ts
     export interface ChartElement extends BaseElement {
       type: 'chart';
       chartKind: 'bar' | 'column' | 'line' | 'pie' | 'other';
       title?: string;
       categories: string[];
       series: { name: string; values: number[]; color?: ColorRef }[];
       chartPartPath?: string; // 如 ppt/charts/chart1.xml
     }
     ```

3. **`Slide` 与 `Deck` 扩展**：
   - `Slide.sourceTemplateId?: string`、`Slide.sourceSlideIndex?: number`（0-based，指向原 `.pptx` 中的第几页）。
   - `Slide.archetype?: string`（如 `cover`、`toc`、`section`、`architecture`、`workflow`、`cards`、`comparison`、`chart-kpi`、`scenario`、`closing` 等）。
   - `Deck.nativeTemplateId?: string`：当存在且服务端存在对应 `<id>.pptx` 底包时，导出自动走 OOXML 克隆回写引擎。

4. **`Template` 扩展**（`packages/core/src/template.ts`）：
   - `kind?: 'procedural' | 'native-pptx'`（缺省为 `'procedural'`，即现有内置模板）。
   - `sourcePptx?: string`（存储文件名 `<id>.pptx`，不暴露绝对路径）。
   - `slideSize?: { w: number; h: number; cx: number; cy: number }`。
   - `nativeSlides?: NativeTemplateSlide[]`：
     ```ts
     export interface TemplateSlot {
       slotId: string;
       ooxmlId: string;
       kind: 'text' | 'image' | 'table' | 'chart';
       role: ElementRole; // title / subtitle / item-title / item-body / kpi-value / footer / image / ...
       sampleText?: string;
       maxChars: number;
       /** 所属视觉分组（如“第 1 张卡片”“L3 层级”），帮助 AI 成组填入 */
       group?: string;
     }

     export interface NativeTemplateSlide {
       index: number; // 原 PPTX 第几页（0-based）
       name: string; // 自动归纳的页名，如 "07 · 四层分层架构"
       archetype: string; // cover / toc / section / cards / workflow / architecture / comparison / kpi / image-text / table / chart / closing / general
       description: string; // 面向 AI 的 1 句话适用场景说明
       slide: Slide; // 完整解析出的可渲染 Slide 原型（含全部图形、背景图、媒体 URL、ooxmlId）
       slots: TemplateSlot[]; // 识别出的可替换业务内容槽位（不含固定 Logo、装饰纯色块、页码、固定版权页脚）
       repeatable?: boolean; // 是否允许在同一份 PPT 中复用多次（cover/toc/closing 默认 false，内容页默认 true）
     }
     ```
   - `mediaAssets?: { name: string; url: string; width?: number; height?: number }[]`：原 PPTX `ppt/media/` 中的可用配图清单，供模板中心浏览和工作台插入素材使用。

5. **Patch 协议安全边界**（`packages/core/src/patch.ts`）：
   - `FORBIDDEN_SET_KEYS` 增加 `'ooxmlId'`，防止 AI 或前端误改绑定锚点；
   - `update_slide` 允许保留 `sourceTemplateId`/`sourceSlideIndex` 不被普通 `update_slide` 意外清空；
   - `cloneElement`（工作台复制/粘贴元素 `Ctrl+C`/`Ctrl+V`/`Ctrl+D`）必须**剥离 `ooxmlId` 和 `slotId`**，使复制出来的元素作为“自由新增元素”写入 OOXML，避免与原节点产生重复 ID 冲突！
   - 复制整页（`SlideList` 复制当前页）保留 `sourceTemplateId`/`sourceSlideIndex`，导出时该页会从底包重新克隆一份独立的 `slideN.xml`。

---

## 6. 端到端业务流程设计

### 6.1 阶段一：PPTX 导入与深度解析（`server/src/templates/pptxParser.ts`）

当用户在模板中心上传 `.pptx` / `.potx` 文件时，调用 `POST /api/templates/import`：
1. **安全与解压**：执行 `assertZipSafe(buf)`，拒绝含 `<!DOCTYPE`/`<!ENTITY` 的 XML，将原始 Buffer 写入 `storage/templates/<id>.pptx`。
2. **主题提取**：复用现有 `extractThemeFromPptx()` 获取 `colors`、`fonts`、`slideSize`。
3. **媒体提取**：遍历 `ppt/media/*`，仅允许安全图片格式（`png/jpg/jpeg/gif/webp`，对 `emf/wmf/svg` 做安全过滤：SVG 允许落盘因已有沙箱 CSP，不支持的矢量格式记录跳过不中断导入），写入 `storage/assets/tpl-<id>/`。
4. **母版与版式继承解析（只读母版层设计）**：解析每页对应的 `slideLayout` 和 `slideMaster` 的背景（`<p:bg>`）与非占位符固定图形，放入每页的只读底层字段 `Slide.masterElements`（供前端渲染在底层，整页可通过 `showMaster` 开关控制对应 OOXML 的 `showMasterSp="0"`；导出时原封不动保留 `slideMasters` 与 `slideLayouts`，不拆改母版文件）。而单页 `<p:spTree>` 内自身包含的所有图形、Logo、装饰、背景图与文本框（两份实测企业模板几乎所有可见元素都在单页 `<p:spTree>` 中）全部进入 `Slide.elements`，保持与 `slide<i>.xml` 的 1:1 `ooxmlId` 绑定，支持在工作台任意解锁、移动、缩放与删除。
5. **0 页 `.potx` 与“仅提配色”模式兼容**：`POST /api/templates/import` 支持可选表单字段 `mode: 'native' | 'theme-only'`（默认 `'native'`）。当上传文件为 `mode='theme-only'`，或 `mode='native'` 但检测到文件包含 **0 页幻灯片**（纯母版 `.potx`）时，自动走原有“提取主题色与字体 + 套用基础模板”路径，并在响应中返回 `importMode: 'theme-only'` 与原因说明，前端以提示条告知用户。
5. **逐页元素解析**：按 `<p:spTree>` 文档顺序（即 z-index 叠放顺序）解析：
   - `<p:sp>`：区分纯文本框与带填充/边框的形状（形状内有文字则生成带 `text` 的 `ShapeElement`），解析 `xfrm`（坐标/旋转/翻转）、`prstGeom`（映射为 `rect/roundRect/ellipse/triangle/chevron/parallelogram/line` 或 `custom`）、`solidFill` / `gradFill`、`ln`（宽度/颜色/`prstDash`）、`effectLst/outerShdw`（投影）、`txBody`（段落文本、字号、加粗、对齐、行距、主题色 `schemeClr` 解析为 `theme:*` 或真实 hex）。
   - `<p:pic>`：通过 `slideX.xml.rels` 的 `rId` 找到媒体文件并映射为 `/assets/tpl-<id>/<file>`，解析 `srcRect` 裁剪（推算 `cover/contain/stretch`）和 `prstGeom`（若为 `ellipse` 则 `clipShape: 'ellipse'`）。
   - `<p:cxnSp>`：解析为 `ShapeElement(shape: 'connector')`，记录起点/终点、线宽、虚线和箭头。
   - `<p:graphicFrame>`：
     - 含 `<a:tbl>` → 解析为 `TableElement`（含表头颜色、单元格文本与合并兜底）。
     - 含 `<c:chart>` → 顺着 `rels` 读取 `ppt/charts/chartN.xml`，提取图表类型（柱/折/饼）、标题、类别轴 `<c:cat>` 与各系列 `<c:ser>` 名称及数值，生成 `ChartElement`。
   - `<p:grpSp>`：递归展开子元素并按组 `chOff`/`chExt` → `off`/`ext` 仿射换算坐标，`ooxmlId` 记录为 `"grpId/childId"`。
6. **页面角色与内容槽位智能分类（纯确定性规则，零 LLM 调用，毫秒级完成）**：
   - **固定装饰/非槽位过滤**（不列入 `slots`，且默认 `locked: true` 防误拖，用户工作台可一键解锁）：
     - 无文字的纯装饰形状、连接线、全屏/半屏背景图（面积 > 45% 画布且位于底层）、重复出现在 ≥3 页相同位置的 Logo 图与页脚版权文本（如“上海聚数信息科技有限公司”“www.tecpie.com”）、纯序号/装饰徽章文本（如 `"01"`、`"02"`、`"•"`、`"STEP 01"`、`"CONTENTS"`、`"SECTION"`、`pageNumber`）。
   - **内容槽位提取（`slots`）**：
     - 其余含可读文本的形状/文本框按字号、位置（顶部大字 → `title` / `subtitle`，卡片内标题/正文 → `item-title` / `item-body`，大字号含数字/百分号 → `kpi-value`，底部信息 → `meta`）归类；
     - 按文本框宽高与字号 + 原示例字符数计算合理的 `maxChars = Math.max(原示例字数 * 1.25, 几何容纳字数 * 0.85)`；
     - 按空间邻近聚类赋予 `group`（如 `"卡片 1"`、`"L3 层"`），方便 AI 成组填词。
   - **页面 `archetype` 分类**：
     - 第 1 页 → `cover`；最后 1 页（或含“感谢/谢谢/THANK YOU”）→ `closing`；含“目录/CONTENTS”且有 3+ 条目 → `toc`；文本槽位 ≤3 且有大字号序号 → `section`；含 `chart` → `chart`；含 `table` → `table`；形状数 ≥45 且呈分层/矩阵结构 → `architecture`；含“步骤/流程/阶段/路径/闭环”或编号 ≥4 步 → `workflow`；含 2~6 个独立非背景内容图 → `image-text`；含明显左右双栏对比 → `comparison`；其余按槽位结构归为 `cards` 或 `general`。

### 6.2 阶段二：模板中心真实预览与管理
- `GET /api/templates/:id/preview`：
  - 若 `template.kind === 'native-pptx'`，直接返回由 `template.nativeSlides.map(s => s.slide)` 组装的真实 `Deck`（所有 15/16 页原样呈现！），不再套用 `SAMPLE_OUTLINE`！
  - 若为传统规则模板，保持原逻辑不变。
- `web/src/pages/Templates.tsx`：
  - 模板卡片增加「原生 PPTX · N 页」徽章；
  - 模板详情弹窗针对原生模板：右侧按页展示原模板全部真实页面缩略图 + 每页识别出的 `archetype` 标签与可替换槽位数（如“12 个文本槽位”），并支持查看该模板提取出的「媒体素材库」；左侧保留基本信息、适用场景、推荐流程，**主题色与字体展示为只读参考色板**（标注“底包配色由原 PPTX 定义，导出保留原 `theme1.xml`，新建自由元素可参考该色板”），隐藏不适用的程序化版式下拉框，并将底部按钮切换为「下载原 PPTX 底包」与「保存基本信息」。

### 6.3 阶段三：AI 最大化复用模板的生成链路

当项目选择了一个 `kind === 'native-pptx'` 的模板时，改造两段生成流程（传统模板完全走原路径）：

1. **A 段（需求理解 → 资料分析 → 大纲生成）**：
   - 在 `outline` 阶段，检查 `st.brief.templateId`：若指向原生 PPTX 模板，把该模板的 **Page Catalog（精简页面目录）** 注入系统提示词：
     ```text
     可用原模板页面清单（必须优先从中挑选最匹配的页型）：
     - templateSlideIndex=0 [cover] 封面（槽位：主标题≤18字、副标题≤30字、汇报单位≤25字）
     - templateSlideIndex=1 [toc] 汇报目录（4个章节槽位）
     - templateSlideIndex=2 [section] 章节过渡页（可复用）
     - templateSlideIndex=6 [architecture] 四层分层架构图（含4个层级标题 + 16个组件胶囊）
     - ...
     ```
   - `SlideContent` 增加可选字段 `templateSlideIndex?: number`（大纲阶段 LLM 直接为每一页指定最匹配的 `templateSlideIndex`，用户在第 3 步“确认大纲”界面也能看到每页选用了哪个模板页，并支持下拉切换成该模板的任意其他页！）。
   - 若为离线规则模式，按大纲每页的 `layout` 与槽位数，确定性匹配最接近的 `templateSlideIndex`（首尾固定配 `cover`/`closing`，目录配 `toc`，其余按 `archetype` 匹配并轮换避免连续重复）。

2. **B 段（风格 → 规划 → 模板填槽生成 → 检查 → 修正 → 评审）**：
   - **新增 `fillNativeTemplateDeck()`（`server/src/gen/nativeFill.ts`）**：
     - 按确认后的大纲顺序，为每一页从 `template.nativeSlides[templateSlideIndex]` 深拷贝页面原型 `Slide`（保留全部图形、背景图、装饰与 `ooxmlId`，并记录 `sourceTemplateId`、`sourceSlideIndex`）。
     - **LLM 精准填槽**：逐页（或分批并发 3～4 页提速）向 LLM 发送该页的「大纲内容 + 参考资料摘录 + 本页待填 `slots` 列表（含 `slotId`、`role`、`group`、`sampleText`、`maxChars`）」，要求返回严格 JSON：`{ "slots": { "<slotId>": "新内容", ... }, "charts"?: { "<slotId>": { "categories": [...], "series": [...] } }, "notes"?: "..." }`。
     - **字数约束与降级**：严格校验每个槽位输出，保留原文本框的字体/字号/对齐样式；若超过 `maxChars` 则进入后续 `fix` 阶段自动缩字号或精简文字；若 LLM 未配置（离线规则模式），由确定性映射器把大纲的 `title`、`subtitle`、`bullets`、`items` 按角色顺序填入槽位，多余槽位清空或隐藏而不留模板假占位词（绝不残留“一句话概括项目定位…”这类模板示例文字！）。
     - **图片槽位填充**：若用户上传了项目图片，优先填入内容型图片槽位（跳过背景图与 Logo）。

### 6.4 阶段四：工作台高保真渲染与自由排版

1. **渲染器升级**（`web/src/render/SlideView.tsx`）：
   - `ShapeView` 支持线性渐变（SVG `<linearGradient>`，角度与 OOXML `lin/@ang` 对齐）、阴影（CSS `drop-shadow` / `box-shadow`）、虚线（SVG `strokeDasharray`）、连接线（带箭头 marker）、`custom` 形状降级绘制；
   - `ImageView` 支持 `clipShape: 'ellipse'`（`borderRadius: '50%'`）与 `roundRect`；
   - 新增 `ChartView`：用纯轻量 SVG 绘制柱状图、条形图、折线图、饼图（零外部图表库依赖，完全符合 CSP 且导出一致）。
2. **工作台自由排版体验**：
   - 保留现有全部交互：拖拽移动（吸附参考线）、缩放、双击编辑文字、删除（锁定元素提示并可一键解锁）、复制粘贴、插入新文本/形状/图片/表格、撤销/重做、版本历史、AI 局部修改选中元素/当前页/整份。
   - **新增页面弹窗增强**（`SlideList.tsx`）：当项目基于原生 PPTX 模板时，“+ 新增页面”弹窗默认优先展示**原模板的所有真实页面缩略图**供一键插入（同时保留“内置基础版式”Tab 可自由插入空白/标准页）。
   - **属性面板增强**（`Inspector.tsx`）：选中 `ChartElement` 时，提供简洁的“图表标题 + 类别/系列数值表格”编辑区；提供“锁定/解锁”开关，方便用户按需解锁原模板的装饰/Logo 做自由排版。
   - **工作台素材库入口**：当项目使用原生模板且 `template.mediaAssets` 非空时，在工具栏「图片」旁或图片属性面板提供“从模板素材库选用”，让原模板里的 3D 装饰图、图标也能被自由复用。
   - **属性面板主题编辑边界**：在原生模板项目内，允许修改任意单个元素或新增元素的颜色/字体（差量写回对应元素 XML），但隐藏“整体修改 `deck.theme`”入口，避免造成前端变色而导出 `theme1.xml` 未变的不一致。
3. **现有四类关联流程的兼容行为（明确契约）**：
   - **新建空白演示（`Home.tsx` / `POST /api/projects { blank: true }`）**：当选择原生 PPTX 模板时，克隆该模板的第 1 页（封面原型）初始化项目并设置 `deck.nativeTemplateId`，用户进入工作台即可见原模板封面，并通过「+ 新增页面」选用其余原模板页。
   - **工作台 AI `relayout_slide` / `insert_slide`（`server/src/ai/edit.ts`）**：在原生模板项目内，向 `proposeEdit` 注入该模板的 Page Catalog；当用户让 AI “换个版式”或“新增一页”时，优先从 `template.nativeSlides` 挑选匹配的模板页并用 `nativeFill` 填充内容（离线模式下按关键词匹配模板 `archetype`）。
   - **整份套用模板（`POST /api/projects/:id/apply-template`）**：一期允许「原生项目 → 切换为程序化规则模板」（自动清理 `nativeTemplateId`、`sourceTemplateId`、`sourceSlideIndex`、`ooxmlId` 后按原逻辑重排）与「规则模板 ↔ 规则模板」；模板切换器中明确标注原生 PPTX 模板仅支持在“新建项目”时选用，不在同步 `apply-template` 中执行反向重生成。

### 6.5 阶段五：OOXML 克隆与差量回写导出引擎（`server/src/export/ooxmlPatcher.ts`）

导出接口 `GET /api/projects/:id/export.pptx` 与检查渲染入口统一经 `exportDeckToPptx(deck, opts)` 分发：
- 若 `deck.nativeTemplateId` 存在且 `storage/templates/<id>.pptx` 存在 → 走 **OOXML 克隆与差量回写引擎**；否则继续走原有 `pptxgenjs` 引擎。

**OOXML 差量回写核心算法**（使用 `jszip` + `@xmldom/xmldom`）：
1. **载入底包**：加载 `source.pptx` 到 `JSZip`，读取原 `[Content_Types].xml`、`ppt/presentation.xml`、`ppt/_rels/presentation.xml.rels`，以及原所有 `slideX.xml`、`slideX.xml.rels` 与其引用的 `chartN.xml` 备份到内存。
2. **清理旧页清单**：清空目标 zip 中的旧 `ppt/slides/slide*.xml`、`ppt/slides/_rels/slide*.xml.rels` 和未被引用的 `ppt/notesSlides/*`（保留 `slideMasters`、`slideLayouts`、`theme`、`media` 完整不动）。
3. **按 `deck.slides` 顺序重建每一页（`i = 1..M`）**：
   - **情况 A：源自原模板页（`slide.sourceSlideIndex !== undefined`）**：
     1. 克隆原 `slide<srcIdx+1>.xml` 与其 `_rels`，写入为新的 `ppt/slides/slide<i>.xml` 和 `slide<i>.xml.rels`；
     2. **关联独立资源去重**：若该页引用了 `chartN.xml`（且同一模板页被克隆多次），复制出一份独立的 `ppt/charts/chart<newId>.xml`（连同其 `_rels` 和内嵌 `embeddings/*.xlsx` 若有），更新当前页 `.rels` 指向新图表路径并在 `[Content_Types].xml` 注册，避免两页共享同一图表文件导致互相覆盖；
     3. **计算元素差量并打补丁（核心保真机制）**：
        - 建立当前 `slide.elements` 按 `ooxmlId` 的映射表；
        - 遍历原 XML `<p:spTree>` 中所有节点（含 `<p:grpSp>` 内子节点）：
          - 若某原节点的 `ooxmlId` **不在** `slide.elements` 中 → 用户删除了该元素 → 从 `<p:spTree>` 移除该节点；
          - 若存在且**属性未发生变化** → **一字节不改，原样保留**！
          - 若**文本变化**：保留原 `<a:txBody>` 的 `<a:bodyPr>`、`<a:lstStyle>` 及第一段 `<a:pPr>` 和 `<a:rPr>`（从而完美保留原字体、渐变字/颜色、行距、缩进），按 `\n` 重建 `<a:p><a:r><a:t>`，仅当用户显式改动了字号/加粗/斜体/颜色/对齐时才覆写对应 `<a:rPr>`/`<a:pPr>` 属性；
          - 若**几何坐标/尺寸/旋转变化**：按 `emu = Math.round(px * 9525)` 更新 `<a:xfrm>` 下的 `<a:off x y>`、`<a:ext cx cy>` 和 `rot`（1° = `60000` 单位）；
          - 若**形状填充/描边变化**：更新 `<p:spPr>` 中对应 `<a:solidFill>`/`<a:ln>`；
          - 若**图片 `src` 被替换**：将新图片写入 `ppt/media/custom_<uid>.<ext>`，在当前页 `.rels` 分配新 `rId`（或更新原 `rId` 目标），更新 `<a:blip r:embed="rId..."/>`，并确保扩展名已在 `[Content_Types].xml` 注册；
          - 若**表格 `rows` 变化**：按原表格 `<a:tblGrid>` 和单元格样式模板同步更新 `<a:tr>`/`<a:tc>` 文本；
          - 若**图表 `categories`/`series` 变化**：更新对应 `chart<newId>.xml` 中 `<c:cat>/<c:strCache>` 与 `<c:val>/<c:numCache>`，并移除该图表 XML 中的 `<c:externalData>` 节点（防止 PowerPoint 打开时用旧内嵌 Excel 覆盖新数据）；若图表未被修改，则连同其原 `embeddings/*.xlsx` 一字节不动保留；
     4. **写入自由新增的元素（无 `ooxmlId`）**：为每个自由新增的 `text` / `shape` / `image` / `table` 分配不冲突的 `cNvPr id`（`maxExistingId + 1` 起），序列化为标准 OOXML `<p:sp>` / `<p:pic>` / `<p:graphicFrame>` 节点追加到 `<p:spTree>` 末尾（新图片同样写入 `ppt/media/` 并注册 `.rels` 与 `[Content_Types].xml`）；
     5. **页面背景与备注**：若用户修改了页面背景，更新 `<p:bg>`；若有 `slide.notes`，生成标准 `notesSlide<i>.xml` 并建立双向 `.rels`。
   - **情况 B：用户在工作台自由新增的非模板页（无 `sourceSlideIndex`）**：
     - 基于底包的空白 `slideLayout` 创建标准空白 `slide<i>.xml`（复用模板的主题与 `slideMaster`），将其全部元素按标准 OOXML 节点写入 `<p:spTree>`。
4. **重建包级清单与完整性校验**：
   - 重写 `ppt/presentation.xml` 中的 `<p:sldIdLst>`（`sldId` 从 `256` 递增，绑定到 `presentation.xml.rels` 中新分配的 `rId`）；
   - 更新 `[Content_Types].xml` 中所有 `slide*.xml`、`notesSlide*.xml`、`chart*.xml` 的 `<Override>` 及媒体扩展名 `<Default>`；
   - 压缩输出有效 `.pptx` Buffer。

---

## 7. 兼容性、安全与降级策略

- **依赖引入**：在 `@pptw/server` 中引入 `@xmldom/xmldom`（纯 JS、零原生编译、广泛验证的 W3C DOM 实现，适合保真修改 OOXML 节点而不破坏命名空间前缀和属性）。
- **XML 安全**：解析任意用户上传 PPTX 中的 XML 前，检测并拦截 `<!DOCTYPE` / `<!ENTITY` 防止 XXE；所有文本写入均通过 DOM `createTextNode`，杜绝 XML 注入或未转义 `& < >` 导致的文档损坏。
- **失败优雅降级**：
  - 导出原生模板项目时，若底包 `.pptx` 因外部误删丢失，记录告警并自动降级使用 `pptxgenjs` 从 `Deck` JSON 导出，同时在响应头附带 `X-PPTW-Export-Warning`（URL 编码）。前端 `Workbench.tsx` 导出动作统一改为 `fetch` + `Blob` 触发下载，读取该响应头并通过 Toast 向用户明确提示，保证用户永远能导出可用文件且知晓降级原因。
  - 若某页原 PPTX 含有极罕见不识别节点（如 SmartArt/OLE 对象），解析阶段静默保留在原 XML 中（不暴露为可编辑元素也不误删），导出时原封不动保留！
- **多页性能**：生成 B 段 LLM 填槽支持并发度控制（例如 3 路并发）并逐页 SSE 推送进度，避免 15 页模板串行耗时过长。

---

## 8. 验收标准（Verification Criteria）

1. **导入真实样本验收**：
   - 导入 `项目介绍通用模板_蓝白简约科技风.pptx`（15 页）和 `项目介绍通用模板_翡翠磨砂科技风.pptx`（16 页），模板中心分别完整展示 15 页和 16 页真实预览，无崩溃、无空白页，背景图/Logo/渐变/阴影/虚线清晰可见，并正确识别页面角色与内容槽位。
2. **AI / 离线生成复用验收**：
   - 选用上述任一原生模板生成新 PPT（离线模式 + 模拟 LLM 均测）：选出的页面全部来自原模板，无模板占位示例残词，字数在合理范围。
3. **自由排版 + 差量导出保真验收**：
   - 在工作台执行：修改标题文字、拖移卡片位置、删除 1 个元素、替换 1 张图片、自由插入 1 个新文本框与 1 个新形状、调整页序、复制 1 页；
   - 导出 `.pptx` 后，使用自动化校验脚本（`jszip` + XML 完整性检查 + `python-pptx` 加载校验，若可用）确认：
     - 文件可无报错打开，所有 `rId` 指向存在的文件，`[Content_Types].xml` 与 `sldIdLst` 完全一致；
     - 未改动原元素的 XML 节点（阴影、渐变、Logo、背景图、连接线、未改图表）完整保留；
     - 修改的文字、移动后的坐标、删除的元素、替换的图片、自由新增的元素与页序全部正确生效。
4. **回归测试验收**：
   - 现有 `pnpm -r typecheck`、`pnpm -r test`、`pnpm build` 全部通过，内置模板导入/生成/导出无回归。

---

## 9. 关键架构拍板清单（供审批复核）

以下 7 项与现有代码契约直接相关的边界已按工程最优原则拍板写入文档，审批时可逐项确认或随时调整：
1. **母版图形边界**：`slideMaster`/`slideLayout` 图形作为只读底层（支持整页 `showMaster` 开关），单页 `<p:spTree>` 内所有图形/Logo/装饰/文本框（实测两份模板几乎全在此层）支持 1:1 解锁、移动、缩放与删除。
2. **关联流程兼容**：“新建空白演示”选原生模板时直接从原封面起稿；工作台 AI `insert_slide`/`relayout_slide` 支持选用原模板页；“整份套用模板”一期支持从原生切到规则模板，暂不做旧项目同步切入原生底包。
3. **主题色一致性**：原生模板主题色/字体在界面上作为只读色板参考（不改写 `theme1.xml`），单元素与新增元素支持自由调色改字并写回对应 XML。
4. **图表回写与降级提示**：未改图表 100% 原样保留；修改图表数值时更新 `chartN.xml` 缓存并剥离过期 `<c:externalData>`（一期不重写 `.xlsx`）；前端导出改为 `fetch + Blob` 以透传降级告警 Toast。
5. **模板生命周期保护**：删除被现存项目引用的原生模板时，仅从模板库隐藏 `<id>.json`，保留底包与媒体目录防断图；原生模板详情提供「下载原 PPTX 底包」替代“另存为/导出 JSON”。
6. **0 页 `.potx` 兼容**：默认原生导入；0 页 `.potx` 自动降级为旧版“提取配色字体”模式并提示，同时导入弹窗保留手动选择“仅提配色”选项。
7. **画幅支持**：一期支持所有 16:9 宽屏变体（按实际 `slideSize` 缩放与还原），非 16:9（如 4:3）原生导入时提示改用“仅提配色”模式。

---

## 10. 留给实施阶段（Builder）自主决定的细节

以下细节不影响整体产品形态，交由实施计划与开发阶段按工程最佳实践确定：
- `pptxParser.ts` 中文本槽位启发式打分阈值与空间聚类算法参数；
- 复杂 `prstGeom`（如星形、梯形、括号等）到前端 SVG 近似图形的映射覆盖清单；
- LLM 填槽的 Prompt 措辞微调、重试次数与并发数默认值；
- 模板中心「素材库」抽屉/Tab 的具体视觉排版细节；
- 单元测试用例文件组织与夹具构建方式。
