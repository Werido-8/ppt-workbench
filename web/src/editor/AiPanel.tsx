/** AI 助手：自动识别当前操作对象（元素 / 页面 / 整份），生成可预览的增量修改 */
import { useEffect, useRef, useState } from 'react';
import type { EditScope } from '@pptw/core';
import { applyPatch, checkScope } from '@pptw/core';
import { api, type EditAttachment } from '../api';
import { Icon } from '../components/Icons';
import { petTaskDone, petTaskError, petTaskStart } from '../components/petStore';
import { navigate, toast, toastError } from '../ui';
import { currentSlide, useEditor } from './store';

interface ImageVariantGroup {
  slideId: string;
  elementId: string;
  originalSrc?: string;
  prompt: string;
  kind: 'illustration' | 'icon';
  items: { id: string; url: string; filename: string; width: number; height: number }[];
  appliedUrl?: string;
  dismissed?: boolean;
}

interface Msg {
  role: 'user' | 'ai' | 'sys';
  text: string;
  meta?: string;
  opsCount?: number;
  attachments?: { filename: string; kind: 'image' | 'text' }[];
  imageVariants?: ImageVariantGroup;
}

interface ActionCard {
  icon: 'sparkle' | 'scissors' | 'palette' | 'layout' | 'note' | 'shield' | 'list';
  title: string;
  desc: string;
  prompt: string;
  visualKind?: 'illustration' | 'icon';
}

const IMAGE_ACTION_CARDS: ActionCard[] = [
  { icon: 'sparkle', title: 'AI 重绘 3 组', desc: '按本页主题与模板风格生成 3 张备选', prompt: '重新生成一张贴合本页主题与参考模板风格的高质感配图', visualKind: 'illustration' },
  { icon: 'palette', title: '更有科技感', desc: '3 组现代数字光效与立体层次方案', prompt: '换一张更具现代科技感与立体光效的视觉插图', visualKind: 'illustration' },
  { icon: 'layout', title: '极简高端风', desc: '3 组克制留白与通透质感编辑插图', prompt: '换一张极简高端、通透磨砂质感的商务插图', visualKind: 'illustration' },
  { icon: 'list', title: '生成 3D 图标', desc: '3 组居中精致 3D 图标素材备选', prompt: '生成一个简洁精致的现代 3D 企业级图标', visualKind: 'icon' },
];

const ACTION_CARDS: Record<EditScope['type'], ActionCard[]> = {
  element: [
    { icon: 'sparkle', title: '润色表达', desc: '更精炼专业、适合高层汇报', prompt: '润色这段文字，使其更精炼专业' },
    { icon: 'scissors', title: '精简字数', desc: '压缩篇幅至原来一半，保留重点', prompt: '精简到原来一半，突出核心结论' },
    { icon: 'palette', title: '视觉强调', desc: '加粗并套用当前母版主题色', prompt: '加粗并改为主题色' },
    { icon: 'list', title: '正式表达', desc: '改为更严谨的商务汇报口吻', prompt: '改成更正式的表达' },
  ],
  slide: [
    { icon: 'layout', title: '智能重排', desc: '优化对齐、留白与信息层次', prompt: '重新排版' },
    { icon: 'sparkle', title: '卡片化布局', desc: '将要点重组为结构化卡片', prompt: '改为卡片式布局' },
    { icon: 'scissors', title: '精简本页', desc: '删减冗余文字，避免溢出拥挤', prompt: '精简本页文字' },
    { icon: 'note', title: '补充讲稿', desc: '为当前页自动生成演讲者备注', prompt: '补充讲稿备注' },
  ],
  deck: [
    { icon: 'sparkle', title: '统一标题风格', desc: '全篇改为结论先行、力度一致', prompt: '统一各页标题风格，结论先行' },
    { icon: 'shield', title: '核查夸大表述', desc: '排查无数据依据或夸张措辞', prompt: '检查是否有夸大或无依据的表述' },
    { icon: 'palette', title: '深蓝商务配色', desc: '整份切换为沉稳深蓝商务风', prompt: '整体配色改为深蓝商务风' },
    { icon: 'layout', title: '套用科技模板', desc: '保留内容一键套用科技产品风', prompt: '套用科技产品模板' },
  ],
};

function CardIcon({ name }: { name: ActionCard['icon'] }) {
  switch (name) {
    case 'sparkle':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7L12 3z" />
        </svg>
      );
    case 'scissors':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="6" cy="6" r="3" />
          <circle cx="6" cy="18" r="3" />
          <line x1="20" y1="4" x2="8.12" y2="15.88" />
          <line x1="14.47" y1="14.48" x2="20" y2="20" />
          <line x1="8.12" y1="8.12" x2="12" y2="12" />
        </svg>
      );
    case 'palette':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="13.5" cy="6.5" r="1" />
          <circle cx="17.5" cy="10.5" r="1" />
          <circle cx="8.5" cy="7.5" r="1" />
          <circle cx="6.5" cy="12.5" r="1" />
          <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6z" />
        </svg>
      );
    case 'layout':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <line x1="9" y1="21" x2="9" y2="9" />
        </svg>
      );
    case 'note':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
    case 'shield':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <polyline points="9 12 11 14 15 10" />
        </svg>
      );
    case 'list':
      return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <line x1="8" y1="6" x2="21" y2="6" />
          <line x1="8" y1="12" x2="21" y2="12" />
          <line x1="8" y1="18" x2="21" y2="18" />
          <line x1="3" y1="6" x2="3.01" y2="6" />
          <line x1="3" y1="12" x2="3.01" y2="12" />
          <line x1="3" y1="18" x2="3.01" y2="18" />
        </svg>
      );
  }
}

/** 空白对话时的建筑感幻灯片 + AI 精改矢量占位插图（自适应三套主题 Token） */
function AiEmptyIllustration({ scopeType }: { scopeType: EditScope['type'] }) {
  const subtitle =
    scopeType === 'element'
      ? '已锁定选中元素，修改不会影响页面其他内容'
      : scopeType === 'slide'
        ? '可智能重排当前页、优化文案或生成演讲稿'
        : '支持跨页统一标题风格、配色与内容质检';
  return (
    <div className="ai-empty-hero">
      <div className="ai-illus" aria-hidden="true">
        <svg width="176" height="112" viewBox="0 0 176 112" fill="none">
          <defs>
            <linearGradient id="ai-glow" x1="0" y1="0" x2="176" y2="112" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {/* 背景柔光光晕 */}
          <ellipse cx="88" cy="58" rx="68" ry="40" fill="url(#ai-glow)" />
          {/* 底层斜放幻灯片卡片 */}
          <rect x="26" y="24" width="96" height="62" rx="8" fill="var(--panel-muted)" stroke="var(--line-strong)" strokeWidth="1.2" transform="rotate(-5 74 55)" />
          {/* 主幻灯片卡片 */}
          <rect x="38" y="20" width="102" height="66" rx="8" fill="var(--panel)" stroke="var(--line-strong)" strokeWidth="1.3" />
          {/* 顶部装饰条 */}
          <rect x="48" y="30" width="22" height="4" rx="2" fill="var(--accent)" />
          <rect x="48" y="39" width="52" height="6" rx="2.5" fill="var(--text)" fillOpacity="0.72" />
          {/* 卡片内两栏骨架 */}
          <rect x="48" y="51" width="38" height="26" rx="4" fill="var(--panel-muted)" stroke="var(--line)" strokeWidth="1" />
          <rect x="53" y="57" width="20" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.5" />
          <rect x="53" y="63" width="28" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.3" />
          <rect x="53" y="69" width="24" height="3" rx="1.5" fill="var(--muted)" fillOpacity="0.3" />
          {/* 右侧被 AI 作用域框选高亮的图表块 */}
          <rect x="92" y="51" width="38" height="26" rx="4" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.2" strokeDasharray="3 2" />
          <rect x="98" y="65" width="5" height="8" rx="1.5" fill="var(--accent)" fillOpacity="0.55" />
          <rect x="106" y="60" width="5" height="13" rx="1.5" fill="var(--accent)" fillOpacity="0.8" />
          <rect x="114" y="55" width="5" height="18" rx="1.5" fill="var(--accent)" />
          <rect x="122" y="62" width="4" height="11" rx="1.5" fill="var(--accent)" fillOpacity="0.45" />
          {/* 右上角 AI 星芒徽章 */}
          <circle cx="142" cy="24" r="14" fill="var(--panel)" stroke="var(--accent)" strokeWidth="1.3" />
          <path
            d="M142 16l1.7 4.8L148.5 22.5l-4.8 1.7L142 29l-1.7-4.8-4.8-1.7 4.8-1.7L142 16z"
            fill="var(--accent)"
          />
          {/* 左下微小星点 */}
          <circle cx="28" cy="84" r="2.2" fill="var(--accent)" fillOpacity="0.55" />
          <circle cx="155" cy="76" r="1.8" fill="var(--accent)" fillOpacity="0.4" />
        </svg>
      </div>
      <div className="ai-empty-title">作用域锁定 · AI 精准精改</div>
      <div className="ai-empty-sub">{subtitle}</div>
    </div>
  );
}

export function AiPanel({
  activeModel,
  pendingImagePrompt,
  onConsumeImagePrompt,
}: {
  activeModel?: string | null;
  pendingImagePrompt?: string | null;
  onConsumeImagePrompt?: () => void;
}) {
  const state = useEditor();
  const { deck, selected, slideId, proposal, projectId } = state;
  const [mode, setMode] = useState<'auto' | EditScope['type']>('auto');
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<(EditAttachment & { key: string; chars?: number })[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [busyHint, setBusyHint] = useState('正在分析作用域并生成预览补丁…');
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`pptw-chat-${projectId}`) ?? '[]');
    } catch {
      return [];
    }
  });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    localStorage.setItem(`pptw-chat-${projectId}`, JSON.stringify(msgs.slice(-60)));
    end.current?.scrollIntoView({ behavior: 'smooth' });
  }, [msgs, projectId]);

  const slide = deck ? currentSlide(state) : null;
  const autoType: EditScope['type'] = selected.length ? 'element' : 'slide';
  const type = mode === 'auto' ? autoType : mode === 'element' && !selected.length ? 'slide' : mode;
  const scope: EditScope | null = !slide
    ? null
    : type === 'element'
      ? { type: 'element', slideId: slide.id, elementIds: selected }
      : type === 'slide'
        ? { type: 'slide', slideId: slide.id }
        : { type: 'deck' };

  const scopeLabel =
    type === 'element'
      ? `第 ${deck!.slides.indexOf(slide!) + 1} 页 · ${selected.length} 个元素（${slide!.elements
          .filter((e) => selected.includes(e.id))
          .map((e) => e.name ?? e.type)
          .slice(0, 2)
          .join('、')}）`
      : type === 'slide'
        ? `第 ${deck ? deck.slides.findIndex((s) => s.id === slideId) + 1 : 0} 页（整页）`
        : `整份演示（${deck?.slides.length ?? 0} 页）`;

  const attachFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (!arr.length || uploading) return;
    setUploading(true);
    try {
      const res = await api.uploadFiles(projectId, arr);
      const next: (EditAttachment & { key: string; chars?: number })[] = [];
      for (const item of res) {
        if ('error' in item) {
          toastError(new Error(`${item.filename}：${item.error}`));
          continue;
        }
        next.push({
          key: item.id,
          id: item.id,
          filename: item.filename,
          kind: item.kind === 'image' ? 'image' : 'text',
          url: item.url,
          chars: item.chars,
        });
      }
      if (next.length) {
        setAttachments((cur) => [...cur, ...next]);
        toast(`已附带 ${next.length} 份素材/文件`);
      }
    } catch (e) {
      toastError(e);
    } finally {
      setUploading(false);
    }
  };

  const attachClipboardText = (txt: string, label = '剪贴板文字') => {
    const clean = txt.trim();
    if (!clean) return;
    setAttachments((cur) => [
      ...cur,
      {
        key: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        filename: `${label}.txt`,
        kind: 'text',
        excerpt: clean.slice(0, 12000),
        chars: clean.length,
      },
    ]);
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgs = items.filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).filter((f): f is File => !!f);
    if (imgs.length) {
      e.preventDefault();
      await attachFiles(imgs);
      return;
    }
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length) {
      e.preventDefault();
      await attachFiles(files);
      return;
    }
    const txt = e.clipboardData?.getData('text/plain') ?? '';
    if (txt.trim().length > 260 || txt.split('\n').length >= 5) {
      e.preventDefault();
      attachClipboardText(txt, '剪贴板文本片段');
      toast('已将长文本附带为参考资料卡片');
    }
  };

  const pasteFromSystemClipboard = async () => {
    if (!navigator.clipboard) {
      toast('请直接在输入框中 Ctrl+V 粘贴文字或图片');
      return;
    }
    try {
      if (navigator.clipboard.read) {
        const clipItems = await navigator.clipboard.read();
        const files: File[] = [];
        for (const ci of clipItems) {
          const imgType = ci.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await ci.getType(imgType);
            const ext = imgType.split('/')[1] || 'png';
            files.push(new File([blob], `clipboard-${Date.now()}.${ext}`, { type: imgType }));
          }
        }
        if (files.length) {
          await attachFiles(files);
          return;
        }
      }
      const txt = await navigator.clipboard.readText();
      if (txt.trim()) {
        attachClipboardText(txt);
        toast('已附带剪贴板文字');
      } else {
        toast('剪贴板为空');
      }
    } catch {
      toast('请直接在输入框中使用 Ctrl+V 粘贴图片或文字');
    }
  };

  const selectedEls = slide ? slide.elements.filter((e) => selected.includes(e.id)) : [];
  const singleSelected = type === 'element' && selectedEls.length === 1 ? selectedEls[0] : null;
  const isVisualTarget = !!singleSelected && (singleSelected.type === 'image' || (singleSelected.type === 'shape' && (!singleSelected.text || singleSelected.text.length <= 8)));

  const shouldUseImageVariants = (text: string, forceKind?: 'illustration' | 'icon'): boolean => {
    if (!singleSelected) return false;
    if (forceKind) return true;
    const asksGeometryOnly = /(大小|尺寸|宽高|位置|左移|右移|上移|下移|旋转|阴影|圆角|删除|去掉|裁剪|透明度)/.test(text) && !/(换|重绘|重新生成|重画|生成|画)/.test(text);
    if (asksGeometryOnly) return false;
    if (singleSelected.type === 'image') {
      return /(换|重绘|重新生成|重画|生成|配图|插图|图标|icon|风格|科技感|极简|3d|立体|写实|画一张|图片|图)/i.test(text);
    }
    if (singleSelected.type === 'shape') {
      return /(换.*图|重绘|重新生成.*图标|生成.*图标|换.*图标|3d.*图标|配图|插图|icon)/i.test(text);
    }
    return false;
  };

  const applyVariant = (msgIdx: number, url: string, filename: string) => {
    const m = msgs[msgIdx];
    const g = m?.imageVariants;
    if (!g || !deck) return;
    const targetSlide = deck.slides.find((s) => s.id === g.slideId);
    const targetEl = targetSlide?.elements.find((e) => e.id === g.elementId);
    if (!targetSlide || !targetEl) {
      toast('原目标元素已不存在，请重新选中元素');
      return;
    }
    if (targetEl.type === 'image') {
      useEditor.getState().apply(
        [{ op: 'update_element', slideId: g.slideId, elementId: g.elementId, set: { src: url, alt: filename } }],
        'AI 替换配图',
      );
    } else {
      // 图标形状转换为可编辑图片元素（保持精确位置与尺寸，支持 Ctrl+Z 撤销）
      const nextImg = {
        id: targetEl.id,
        type: 'image' as const,
        role: 'image' as const,
        name: targetEl.name || filename,
        x: targetEl.x,
        y: targetEl.y,
        w: targetEl.w,
        h: targetEl.h,
        src: url,
        fit: 'cover' as const,
        clipShape: g.kind === 'icon' ? ('roundRect' as const) : ('roundRect' as const),
        alt: filename,
      };
      useEditor.getState().apply(
        [
          { op: 'remove_element', slideId: g.slideId, elementId: g.elementId },
          { op: 'add_element', slideId: g.slideId, element: nextImg },
        ],
        'AI 替换为图片/图标',
      );
    }
    setMsgs((cur) =>
      cur.map((item, idx) =>
        idx === msgIdx && item.imageVariants
          ? { ...item, imageVariants: { ...item.imageVariants, appliedUrl: url, dismissed: false } }
          : item,
      ),
    );
    toast('已替换选中元素（支持 Ctrl+Z 撤销）');
  };

  const restoreOriginalVariant = (msgIdx: number) => {
    const g = msgs[msgIdx]?.imageVariants;
    if (!g?.originalSrc) return;
    useEditor.getState().apply(
      [{ op: 'update_element', slideId: g.slideId, elementId: g.elementId, set: { src: g.originalSrc } }],
      '恢复原图',
    );
    setMsgs((cur) =>
      cur.map((item, idx) =>
        idx === msgIdx && item.imageVariants ? { ...item, imageVariants: { ...item.imageVariants, appliedUrl: undefined } } : item,
      ),
    );
    toast('已恢复原图');
  };

  const dismissVariants = (msgIdx: number) => {
    setMsgs((cur) =>
      cur.map((item, idx) =>
        idx === msgIdx && item.imageVariants ? { ...item, imageVariants: { ...item.imageVariants, dismissed: true } } : item,
      ),
    );
  };

  const runImageVariants = async (rawInstruction: string, forceKind?: 'illustration' | 'icon') => {
    if (!deck || !slide || !singleSelected || busy) return;
    const isIcon =
      forceKind === 'icon' ||
      /图标|icon|徽章|badge/i.test(rawInstruction) ||
      (singleSelected.w <= 180 && singleSelected.h <= 180);
    const kind: 'illustration' | 'icon' = isIcon ? 'icon' : 'illustration';
    const slideTitle =
      slide.elements.find((e) => e.type === 'text' && e.role === 'title')?.type === 'text'
        ? (slide.elements.find((e) => e.type === 'text' && e.role === 'title') as { text: string }).text
        : deck.title;
    const existingAlt = singleSelected.type === 'image' && singleSelected.alt ? singleSelected.alt : singleSelected.name ?? '';
    const composedPrompt = [
      `Slide topic: ${slideTitle}.`,
      existingAlt ? `Original element context: ${existingAlt}.` : '',
      `User requirement: ${rawInstruction}.`,
    ]
      .filter(Boolean)
      .join(' ');

    setBusy(true);
    setBusyHint(`正在参考当前模板风格并发绘制 3 组${kind === 'icon' ? '图标' : '配图'}备选…`);
    setMsgs((m) => [...m, { role: 'user', text: rawInstruction, meta: scopeLabel }]);
    setInput('');
    petTaskStart('ai-edit', 'AI 重绘 3 组备选', rawInstruction.slice(0, 20), 45);
    try {
      const r = await api.generateAiImageVariants(projectId, {
        prompt: composedPrompt,
        count: 3,
        width: Math.max(128, Math.round(singleSelected.w)),
        height: Math.max(128, Math.round(singleSelected.h)),
        kind,
        templateId: deck.templateId,
      });
      const tplNote = r.templateName ? `已参考模板「${r.templateName}」视觉风格` : '已匹配当前主题色板';
      setMsgs((m) => [
        ...m,
        {
          role: 'ai',
          text: `已为你生成 ${r.variants.length} 组差异化${kind === 'icon' ? '图标' : '配图'}方案（${tplNote}），点击任意方案即可实时替换，或直接忽略：`,
          meta: `${r.model ?? 'AI 生图引擎'} · ${r.variants.length} 组备选`,
          imageVariants: {
            slideId: slide.id,
            elementId: singleSelected.id,
            originalSrc: singleSelected.type === 'image' ? singleSelected.src : undefined,
            prompt: rawInstruction,
            kind,
            items: r.variants,
          },
        },
      ]);
      petTaskDone('ai-edit', '3 组备选已生成', '请在右侧挑选替换或忽略');
    } catch (e) {
      setMsgs((m) => [...m, { role: 'sys', text: `AI 重绘失败：${(e as Error).message}` }]);
      petTaskError('ai-edit', 'AI 重绘', (e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
      setBusyHint('正在分析作用域并生成预览补丁…');
    }
  };

  const send = async (rawText: string, forceVisualKind?: 'illustration' | 'icon') => {
    const hasAtt = attachments.length > 0;
    const text = rawText.trim() || (hasAtt ? '请结合附带的资料与图片优化当前内容' : '');
    if (!deck || !scope || !text || busy) return;
    if (proposal) {
      toast('请先应用或放弃当前的修改预览');
      return;
    }
    // 选中图片/图标元素且意图是重绘/换图时，自动走 3 组 AI 生图备选流程
    if (!hasAtt && shouldUseImageVariants(text, forceVisualKind)) {
      await runImageVariants(text, forceVisualKind);
      return;
    }
    const payloadAtts: EditAttachment[] = attachments.map(({ id, filename, kind, url, excerpt }) => ({ id, filename, kind, url, excerpt }));
    setBusy(true);
    setBusyHint('正在分析作用域并生成预览补丁…');
    setMsgs((m) => [
      ...m,
      {
        role: 'user',
        text,
        meta: scopeLabel,
        attachments: payloadAtts.map((a) => ({ filename: a.filename, kind: a.kind })),
      },
    ]);
    setInput('');
    setAttachments([]);
    petTaskStart('ai-edit', 'AI 精改中', text.slice(0, 20), 40);
    try {
      const r = await api.aiEdit(projectId, scope, text, deck, payloadAtts);
      const meta = `${r.model ?? '模型引擎'} · ${r.ops.length} 项增量改动${r.rejected.length ? ` · 拦截 ${r.rejected.length} 项越界` : ''}`;
      const rej = r.rejected.length ? `\n已拦截越界：${r.rejected.map((x) => x.reason).join('；')}` : '';
      setMsgs((m) => [...m, { role: 'ai', text: r.summary + rej, meta, opsCount: r.ops.length }]);
      const bad = new Set(checkScope(deck, scope, r.ops).map((v) => v.index));
      if (bad.size) r.ops = r.ops.filter((_, i) => !bad.has(i));
      if (r.ops.length) {
        const pv = applyPatch(deck, r.ops);
        useEditor.getState().setProposal({ ...r, instruction: text, scope, previewDeck: pv.deck, touched: [...new Set([...r.touched, ...pv.touched])] });
        const first = pv.deck.slides.find((s) => pv.touched.includes(s.id) || s.elements.some((e) => pv.touched.includes(e.id)));
        if (first && scope.type === 'deck') useEditor.setState({ slideId: first.id });
      }
      petTaskDone('ai-edit', 'AI 精改预览已生成', `${r.ops.length} 项改动待确认`);
    } catch (e) {
      setMsgs((m) => [...m, { role: 'sys', text: `执行失败：${(e as Error).message}` }]);
      petTaskError('ai-edit', 'AI 精改', (e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  // 响应电子宠物便签「发给 AI」快捷事件 & 属性栏「AI 重绘 3 组备选」事件
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    const onPetSend = (e: Event) => {
      const text = (e as CustomEvent<{ text?: string }>).detail?.text;
      if (text) void sendRef.current(text);
    };
    window.addEventListener('pptw:ai-send', onPetSend);
    return () => window.removeEventListener('pptw:ai-send', onPetSend);
  }, []);

  useEffect(() => {
    if (!pendingImagePrompt || busy) return;
    onConsumeImagePrompt?.();
    void sendRef.current(pendingImagePrompt, 'illustration');
  }, [pendingImagePrompt, busy, onConsumeImagePrompt]);

  const cards = isVisualTarget && singleSelected?.type === 'image' ? IMAGE_ACTION_CARDS : ACTION_CARDS[type];

  return (
    <>
      <div className="ai-scope">
        <div className="ai-header-row">
          <div className="ai-brand-pill">
            <span className={`ai-pulse ${activeModel ? 'on' : 'off'}`} />
            <span>{activeModel ? activeModel.split('/').pop() : '待配置模型'}</span>
          </div>
          {!activeModel ? (
            <button type="button" className="ai-cfg-link" onClick={() => navigate('/settings')}>
              配置模型 →
            </button>
          ) : (
            <span className="faint" style={{ fontSize: 11 }}>先预览 · 可撤销</span>
          )}
        </div>

        <div className="ai-target-box">
          <span className="ai-target-tag">作用域</span>
          <span className="ai-target-val" title={scopeLabel}>{scopeLabel}</span>
        </div>

        <div className="seg">
          {(['auto', 'element', 'slide', 'deck'] as const).map((m) => (
            <button key={m} type="button" className={mode === m ? 'on' : ''} disabled={m === 'element' && !selected.length} onClick={() => setMode(m)}>
              {{ auto: '自动', element: '选中元素', slide: '当前页', deck: '整份' }[m]}
            </button>
          ))}
        </div>
      </div>

      <div className="chat">
        {msgs.length === 0 ? (
          <div className="ai-empty-wrap">
            <AiEmptyIllustration scopeType={type} />
            <div className="ai-action-grid">
              {cards.map((c) => (
                <button key={c.title} type="button" className="ai-action-card" disabled={busy} onClick={() => send(c.prompt, c.visualKind)}>
                  <span className="ai-action-ico">
                    <CardIcon name={c.icon} />
                  </span>
                  <div className="ai-action-txt">
                    <b>{c.title}</b>
                    <span>{c.desc}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {msgs.map((m, i) => (
              <div key={i} className={`msg-row ${m.role}`}>
                {m.role === 'ai' ? <span className="ai-avatar">✦</span> : null}
                <div className={`msg ${m.role}`}>
                  {m.attachments?.length ? (
                    <div className="ai-msg-atts">
                      {m.attachments.map((a, ai) => (
                        <span key={ai} className="ai-msg-att">
                          <Icon name={a.kind === 'image' ? 'image' : 'fileText'} size={11} />
                          {a.filename}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {m.text}
                  {m.imageVariants ? (
                    m.imageVariants.dismissed ? (
                      <div className="ai-var-dismissed">已忽略该组备选方案</div>
                    ) : (
                      <div className="ai-var-wrap">
                        <div className="ai-var-grid">
                          {m.imageVariants.items.map((item, vi) => {
                            const isApplied = m.imageVariants?.appliedUrl === item.url;
                            return (
                              <div key={item.id} className={`ai-var-card ${isApplied ? 'applied' : ''}`}>
                                <button
                                  type="button"
                                  className="ai-var-thumb"
                                  onClick={() => setPreviewImg(item.url)}
                                  title="点击放大预览"
                                >
                                  <img src={item.url} alt={`方案 ${vi + 1}`} />
                                  <span className="ai-var-idx">方案 {vi + 1}</span>
                                </button>
                                <button
                                  type="button"
                                  className={`btn sm ${isApplied ? 'primary' : ''}`}
                                  style={{ width: '100%', height: 26, fontSize: 11 }}
                                  onClick={() => applyVariant(i, item.url, item.filename)}
                                >
                                  {isApplied ? '✓ 已替换' : '选用替换'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                        <div className="ai-var-actions">
                          <button
                            type="button"
                            className="btn sm ghost"
                            disabled={busy}
                            onClick={() => void runImageVariants(m.imageVariants!.prompt, m.imageVariants!.kind)}
                          >
                            <Icon name="sparkles" size={11} />
                            再生成 3 张
                          </button>
                          {m.imageVariants.appliedUrl && m.imageVariants.originalSrc ? (
                            <button type="button" className="btn sm ghost" onClick={() => restoreOriginalVariant(i)}>
                              恢复原图
                            </button>
                          ) : null}
                          <button type="button" className="btn sm ghost" onClick={() => dismissVariants(i)}>
                            忽略
                          </button>
                        </div>
                      </div>
                    )
                  ) : null}
                  {m.meta ? <div className="meta">{m.meta}</div> : null}
                </div>
              </div>
            ))}
            {busy ? (
              <div className="msg-row ai">
                <span className="ai-avatar">✦</span>
                <div className="msg ai ai-thinking">
                  <span className="ai-dots"><i /><i /><i /></span>
                  <span>{busyHint}</span>
                </div>
              </div>
            ) : null}
          </>
        )}
        <div ref={end} />
      </div>

      <div className="ai-input">
        {msgs.length > 0 ? (
          <div className="quick">
            {cards.map((c) => (
              <button key={c.title} type="button" onClick={() => send(c.prompt, c.visualKind)} disabled={busy}>
                ✦ {c.title}
              </button>
            ))}
          </div>
        ) : null}
        <div
          className={`ai-composer ${dragOver ? 'drag' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files?.length) void attachFiles(e.dataTransfer.files);
          }}
        >
          {attachments.length > 0 ? (
            <div className="ai-att-bar">
              {attachments.map((a) => (
                <div key={a.key} className="ai-att-chip" title={a.filename}>
                  {a.kind === 'image' && a.url ? (
                    <img src={a.url} alt={a.filename} className="ai-att-thumb" />
                  ) : (
                    <Icon name="fileText" size={12} />
                  )}
                  <span className="ai-att-name">{a.filename}</span>
                  {a.chars ? <span className="ai-att-meta">{a.chars}字</span> : null}
                  <button
                    type="button"
                    className="ai-att-rm"
                    onClick={() => setAttachments((cur) => cur.filter((x) => x.key !== a.key))}
                    title="移除"
                  >
                    <Icon name="x" size={11} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <textarea
            placeholder={`告诉 AI 如何精改「${type === 'element' ? '选中元素' : type === 'slide' ? '当前页' : '整份 PPT'}」，可直接粘贴图片/文字或上传文件…`}
            value={input}
            disabled={busy}
            rows={2}
            onPaste={(e) => void handlePaste(e)}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
          />
          <input
            ref={fileRef}
            type="file"
            hidden
            multiple
            accept=".docx,.pdf,.pptx,.md,.markdown,.txt,.csv,image/*"
            onChange={(e) => {
              if (e.target.files?.length) void attachFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="ai-composer-foot">
            <div className="ai-composer-tools">
              <button type="button" className="btn ghost sm ai-tool-btn" disabled={busy || uploading} onClick={() => fileRef.current?.click()} title="上传图片或参考文件 (Word/PDF/PPT/MD/TXT)">
                <Icon name="paperclip" size={13} />
              </button>
              <button type="button" className="btn ghost sm ai-tool-btn" disabled={busy || uploading} onClick={() => void pasteFromSystemClipboard()} title="读取剪贴板图片或文字">
                <Icon name="clipboard" size={13} />
              </button>
              {msgs.length > 0 ? (
                <button type="button" className="btn sm ghost" style={{ height: 24, padding: '0 6px', fontSize: 11 }} onClick={() => setMsgs([])}>
                  清空
                </button>
              ) : (
                <span className="faint" style={{ fontSize: 11 }}>{uploading ? '上传中…' : '支持 Ctrl+V 贴图/文'}</span>
              )}
            </div>
            <button type="button" className="ai-send-btn" disabled={busy || (!input.trim() && !attachments.length)} onClick={() => void send(input)} title="发送指令 (Enter)">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
            </button>
          </div>
        </div>
      </div>
      {previewImg ? (
        <div className="modal-bg" onClick={() => setPreviewImg(null)} style={{ zIndex: 1200 }}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680, padding: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <b style={{ fontSize: 13 }}>备选配图放大预览</b>
              <button type="button" className="btn sm ghost" onClick={() => setPreviewImg(null)}>关闭</button>
            </div>
            <img src={previewImg} alt="preview" style={{ width: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: 8 }} />
          </div>
        </div>
      ) : null}
    </>
  );
}
