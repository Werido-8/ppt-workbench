/**
 * 去 AI 味高审美视觉风格预设库（Show, Don't Tell）：
 * 借鉴 frontend-slides 精选设计体系，提供 8 套差异化强烈的视觉风格（2 套 3D 科技风 + 6 套编辑部/发布会风），
 * 让用户在首页看色块小样即可点选，无需费力用文字形容设计风格。
 */

export interface VisualStylePreset {
  id: string;
  name: string;
  enName: string;
  tag: string;
  desc: string;
  /** 用于首页卡片实时预览的微缩配色 */
  preview: {
    bg: string;
    surface: string;
    primary: string;
    accent: string;
    ink: string;
    dark?: boolean;
  };
  /** 注入给大模型的精简视觉 DNA 提示 */
  promptHint: string;
}

// 注意：promptHint 会并入项目需求文本，后端从中识别目标页数，因此文案里不能出现「数字 + 页/张」的写法
const VISUAL_RULE =
  '【视觉主角】封面与核心内容页要有明确的视觉主角：系统开放 AI 配图占位时优先使用贴合主题的 3D 或写实主视觉，否则使用大图表、扁平分层架构图或特大关键数字；主指标与核心中枢可用主色实底或主色微渐变配反白文字，与浅底次级信息拉开强弱，避免整版等宽白卡。【禁止】手绘卡通或低幼 SVG（积木小方块、漂浮虚线轨道、发光气泡球、简笔画齿轮/大脑/灯泡）与花哨霓虹渐变。';

export const VISUAL_STYLE_PRESETS: VisualStylePreset[] = [
  {
    id: 'azure-glass-3d',
    name: '蓝白 3D 玻璃',
    enName: 'Azure Glass 3D',
    tag: '科技 · 汇报',
    desc: '蓝白磨砂玻璃 3D 主视觉 + 主色渐变指标块，明亮通透',
    preview: {
      bg: 'linear-gradient(135deg, #FFFFFF 0%, #EAF3FF 60%, #CFE3FF 100%)',
      surface: 'rgba(255,255,255,0.9)',
      primary: '#1D5BFF',
      accent: '#38B6FF',
      ink: '#0B1F3F',
    },
    promptHint: `【视觉风格预设：蓝白 3D 玻璃 Azure Glass 3D】白至浅冰蓝底（#FFFFFF → #EAF3FF），主色宝蓝（#1D5BFF）、辅色天蓝（#38B6FF）、标题深海军蓝（#0B1F3F）、正文灰蓝（#4A5B75）。3D 主视觉统一为蓝白磨砂玻璃与缎面材质：玻璃波浪、悬浮分层平台、数据立方、等距园区或设备，柔和棚拍光与轻接触阴影。封面左侧大标题、右侧 3D 主视觉；内页以中心 3D 底座加四周引线、左侧蓝色渐变主指标块加右侧图表、左标签右分层架构等构图交替。次级信息用白底大圆角（16px）浅阴影或直接无框排列；底栏为浅蓝底色条承载一句话结论。${VISUAL_RULE}`,
  },
  {
    id: 'jade-industrial-3d',
    name: '翡翠磨砂工业',
    enName: 'Jade Industrial 3D',
    tag: '工业 · 能源',
    desc: '青白底 + 翡翠绿磨砂等距模型，底部色条收结论',
    preview: {
      bg: 'linear-gradient(145deg, #FBFCFC 0%, #EEF6F3 60%, #D3EBE1 100%)',
      surface: '#FFFFFF',
      primary: '#1D8A6C',
      accent: '#F2B233',
      ink: '#14293C',
    },
    promptHint: `【视觉风格预设：翡翠磨砂工业 Jade Industrial 3D】青白底（#FBFCFC → #EEF6F3），主色翡翠绿（#1D8A6C）、亮绿（#2BB07F）、浅薄荷底（#E8F3EF）、标题藏青（#14293C）、正文灰（#5F7183），琥珀色（#F2B233）仅点在最关键的一处。3D 主视觉统一为白色与翡翠绿磨砂材质的等距工业模型：厂区、机组、管线、控制平台或分层底座，细节真实克制。内页以中心等距场景加两侧价值点引线、阶段步骤带、左指标右图表、对照矩阵等构图交替；底栏用翡翠绿实底细色条配反白一句话结论。${VISUAL_RULE}`,
  },
  {
    id: 'frosted-tech',
    name: '极简棚拍白',
    enName: 'Studio Glass',
    tag: '科技 · 平台',
    desc: 'Apple 棚拍浅冷白 + 1px 精密玻璃卡与克制钴蓝点缀',
    preview: {
      bg: 'linear-gradient(135deg, #FFFFFF 0%, #F4F7FB 65%, #E8EFF8 100%)',
      surface: 'rgba(255,255,255,0.92)',
      primary: '#1D4ED8',
      accent: '#0284C7',
      ink: '#0F172A',
    },
    promptHint: `【视觉风格预设：极简棚拍白 Studio Glass（Apple Keynote / Stripe 级质感）】纯白至极浅冷灰白底（#FFFFFF → #F4F7FB），表面采用极净纯白/微磨砂卡片（rgba(255,255,255,0.92) + 1px solid rgba(15,23,42,0.08) 细边框 + 极克制自然投影），深碳黑特大无衬线主标题（#0F172A，字距 -0.025em），钴蓝（#1D4ED8）用于章节序号、核心数据与单页视觉主角的实底色块。封面采用非对称排版（左栏大标题与副标 + 右侧棚拍质感 3D 主视觉），留白充沛。${VISUAL_RULE}`,
  },
  {
    id: 'swiss-modern',
    name: '瑞士现代网格',
    enName: 'Swiss Editorial',
    tag: '战略 · 咨询',
    desc: '麦肯锡/BCG 国际主义栅格、1px 细线分割与红黑高对比',
    preview: {
      bg: '#FAFAFA',
      surface: '#FFFFFF',
      primary: '#DC2626',
      accent: '#111827',
      ink: '#0A0A0A',
    },
    promptHint: `【视觉风格预设：瑞士现代网格 Swiss Editorial（麦肯锡 / 瑞士国际主义画册风）】纯白或极浅灰底（#FAFAFA），全程使用 1px solid #E5E7EB 精密栅格细线划分信息区块，特大粗黑无衬线主标题（46–58px，#0A0A0A，紧凑行高）搭配超大等宽页码/编号（01 / 02），瑞士红（#DC2626）仅作为 3px 强调竖条或核心结论数字点缀；零渐变、零厚重阴影、零圆润花哨气泡，纯粹以字号阶梯、表格矩阵与留白节奏取胜。${VISUAL_RULE}`,
  },
  {
    id: 'bold-signal',
    name: '曜石发布会',
    enName: 'Obsidian Keynote',
    tag: '发布会 · 大屏',
    desc: 'Linear/Apple 暗黑曜石舞台 + 精密细框 Bento 指标矩阵',
    preview: {
      bg: 'linear-gradient(145deg, #090D16 0%, #0F172A 70%, #111827 100%)',
      surface: 'rgba(255,255,255,0.04)',
      primary: '#38BDF8',
      accent: '#E2E8F0',
      ink: '#F8FAFC',
      dark: true,
    },
    promptHint: `【视觉风格预设：曜石发布会 Obsidian Keynote（Apple / Linear 暗黑旗舰风）】极深曜石黑至暗石板底（#090D16 → #0F172A），仅允许一处极克制顶部环境微光（opacity ≤ 0.12），纯白特大主标题（#F8FAFC）配冷灰副标（#94A3B8），内容采用精密 Bento 网格卡片（background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.09); border-radius: 10px），天青（#38BDF8）仅用于特大等宽关键指标与 1px 细高亮线。3D 主视觉用深色金属与烟熏玻璃材质，背景与页面底色一致。${VISUAL_RULE}`,
  },
  {
    id: 'editorial-forest',
    name: '编辑部森林',
    enName: 'Monocle Forest',
    tag: '政企 · 能源',
    desc: '权威白皮书青白纸感 + 深墨绿细线分栏，沉稳克制',
    preview: {
      bg: 'linear-gradient(155deg, #FAFBF9 0%, #F1F6F3 65%, #E7F0EB 100%)',
      surface: '#FFFFFF',
      primary: '#065F46',
      accent: '#0F766E',
      ink: '#0F172A',
    },
    promptHint: `【视觉风格预设：编辑部森林 Monocle Forest（权威政企白皮书 / Monocle 杂志风）】温润青白纸感底（#FAFBF9 → #EEF4F0），深墨绿主色（#065F46）搭配深碳黑正文（#0F172A），用 1px 极细横纵分割线与干净白底卡片构建严谨分栏，核心结论用左侧 3px 深墨绿竖线引用块突出，整体庄重克制、印刷级排版质感。${VISUAL_RULE}`,
  },
  {
    id: 'cobalt-grid',
    name: '精密建筑蓝图',
    enName: 'Architectural Grid',
    tag: '架构 · 研发',
    desc: '工程院级微细坐标底纹 + 利落小圆角分层模块，硬核清晰',
    preview: {
      bg: 'linear-gradient(145deg, #F8FAFC 0%, #F1F5F9 100%)',
      surface: '#FFFFFF',
      primary: '#1E40AF',
      accent: '#334155',
      ink: '#0F172A',
    },
    promptHint: `【视觉风格预设：精密建筑蓝图 Architectural Grid（顶级工程设计院 / Stripe Docs 架构风）】冷白底（#F8FAFC）叠加极淡 40px 坐标细线（rgba(15,23,42,0.035)），小圆角（6px）纯白模块卡 + 1px solid #CBD5E1 利落描边，深钴蓝（#1E40AF）与钛灰（#334155）区分系统层级，大量使用等宽编号（L1 / L2 / 01）、严谨扁平分层泳道图与精准连线箭头。${VISUAL_RULE}`,
  },
  {
    id: 'warm-gallery',
    name: '暖砂策展画廊',
    enName: 'Warm Atelier',
    tag: '提案 · 复盘',
    desc: '暖象牙宣纸底 + 赤陶红与墨黑大留白策展式排版',
    preview: {
      bg: 'linear-gradient(150deg, #FBF8F3 0%, #F3EDE3 100%)',
      surface: '#FFFFFF',
      primary: '#B45309',
      accent: '#1C1917',
      ink: '#1C1917',
    },
    promptHint: `【视觉风格预设：暖砂策展画廊 Warm Atelier（高端设计事务所 / 策展画册风）】暖象牙宣纸底（#FBF8F3 → #F3EDE3），墨黑标题（#1C1917）配赤陶琥珀色（#B45309）极细分割线与章节标号，卡片用极简暖灰 1px 细边框白底（#FFFFFF），保持 35%–45% 呼吸感留白，依靠典雅的版面比例与字重对比呈现温润高级质感。${VISUAL_RULE}`,
  },
];
