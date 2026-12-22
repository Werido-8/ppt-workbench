/**
 * 去 AI 味高审美视觉风格预设库（Show, Don't Tell）：
 * 借鉴 frontend-slides 精选设计体系，提供 6 套差异化强烈、克制高级的视觉风格，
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

export const VISUAL_STYLE_PRESETS: VisualStylePreset[] = [
  {
    id: 'frosted-tech',
    name: '冰蓝玻璃拟态',
    enName: 'Frosted Tech',
    tag: '科技 · 平台',
    desc: '浅冰蓝环境光 + 磨砂白卡与蓝青立体高光，通透现代',
    preview: {
      bg: 'linear-gradient(135deg, #FFFFFF 0%, #EEF4FB 60%, #DCEBFA 100%)',
      surface: 'rgba(255,255,255,0.88)',
      primary: '#1D4ED8',
      accent: '#06B6D4',
      ink: '#0F172A',
    },
    promptHint:
      '【视觉风格预设：冰蓝玻璃拟态 Frosted Tech】使用浅冰蓝至纯白柔和线性渐变背景（#FFFFFF → #EEF4FB → #E2ECF8），前景采用半透明磨砂白卡片（rgba(255,255,255,0.88) + 细白高光描边 + 柔和投影），主色蓝青渐变（#1D4ED8 → #06B6D4），深岩灰文字（#0F172A），留白克制通透。',
  },
  {
    id: 'swiss-modern',
    name: '瑞士现代网格',
    enName: 'Swiss Modern',
    tag: '战略 · 咨询',
    desc: '极致留白、精密细线网格与红黑国际主义高对比排版',
    preview: {
      bg: '#FAFAFA',
      surface: '#FFFFFF',
      primary: '#DC2626',
      accent: '#111827',
      ink: '#0A0A0A',
    },
    promptHint:
      '【视觉风格预设：瑞士现代网格 Swiss Modern】纯白或极浅灰底（#FAFAFA），极简 1px 细线网格分割与严格对齐，粗黑特大无衬线主标题（#0A0A0A）搭配高纯度瑞士红点缀（#DC2626），拒绝花哨渐变和厚重阴影，以排版字号对比与精准留白取胜。',
  },
  {
    id: 'bold-signal',
    name: '深空信号',
    enName: 'Bold Signal',
    tag: '发布会 · 大屏',
    desc: '深炭黑影院舞台 + 高对比电光蓝/琥珀指标卡，视觉冲击力强',
    preview: {
      bg: 'linear-gradient(145deg, #0B1120 0%, #111827 65%, #172554 100%)',
      surface: 'rgba(30,41,59,0.78)',
      primary: '#38BDF8',
      accent: '#F59E0B',
      ink: '#F8FAFC',
      dark: true,
    },
    promptHint:
      '【视觉风格预设：深空信号 Bold Signal】深炭黑至深海蓝暗色背景（#0B1120 → #111827），高对比纯白主标题（#F8FAFC），微发光半透明深色玻璃卡片（rgba(30,41,59,0.78) + 1px rgba(148,163,184,0.22) 边框），关键指标用亮天蓝（#38BDF8）与琥珀金（#F59E0B）强力突出，适合发布会与大屏展示。',
  },
  {
    id: 'editorial-forest',
    name: '编辑部森林',
    enName: 'Editorial Forest',
    tag: '政企 · 能源',
    desc: '温润青白底 + 祖母绿主题色与细线分割，沉稳大气',
    preview: {
      bg: 'linear-gradient(155deg, #FAFCFB 0%, #F1F7F4 60%, #E5F0EB 100%)',
      surface: '#FFFFFF',
      primary: '#047857',
      accent: '#0D9488',
      ink: '#0F172A',
    },
    promptHint:
      '【视觉风格预设：编辑部森林 Editorial Forest】温润青白纸感背景（#FAFCFB → #E7F1EC），深祖母绿主色（#047857）与青绿色点缀（#0D9488），规整细线分隔与干净白色卡片，标题沉稳庄重，适合能源电力、政企汇报与专业架构说明。',
  },
  {
    id: 'cobalt-grid',
    name: '钴蓝建筑蓝图',
    enName: 'Cobalt Grid',
    tag: '架构 · 研发',
    desc: '精密工程细格底纹 + 钴蓝/钛灰分层模块，硬核清晰',
    preview: {
      bg: 'linear-gradient(145deg, #F8FAFC 0%, #EFF6FF 100%)',
      surface: '#FFFFFF',
      primary: '#2563EB',
      accent: '#4F46E5',
      ink: '#0F172A',
    },
    promptHint:
      '【视觉风格预设：钴蓝建筑蓝图 Cobalt Grid】浅冷灰蓝底（#F8FAFC）配极淡工程网格线条感，钴蓝（#2563EB）与靛蓝（#4F46E5）标识层级模块，等宽数字编号与利落直角/小圆角（8px），突出系统架构、数据流与技术指标清晰度。',
  },
  {
    id: 'warm-gallery',
    name: '暖砂极简画廊',
    enName: 'Warm Gallery',
    tag: '提案 · 复盘',
    desc: '暖象牙纸感 + 陶土红与墨黑克制配色，温润高级',
    preview: {
      bg: 'linear-gradient(150deg, #FDFBF7 0%, #F6F1E9 100%)',
      surface: '#FFFFFF',
      primary: '#C2410C',
      accent: '#1C1917',
      ink: '#1C1917',
    },
    promptHint:
      '【视觉风格预设：暖砂极简画廊 Warm Gallery】温暖象牙米白底（#FDFBF7 → #F6F1E9），暖灰细边框白卡，墨黑文字（#1C1917）搭配陶土赤陶色（#C2410C）作为视觉锚点，大面积呼吸感留白，呈现出画廊策展般的高级质感。',
  },
];
