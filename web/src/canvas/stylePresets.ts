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

const ANTI_CARTOON_RULE =
  '【高级感硬性禁令】严禁手绘卡通/低幼感 SVG 等轴测小方块、漂浮虚线轨道圆圈、发光气泡球体、简笔画齿轮/大脑/灯泡或花哨霓虹渐变；无参考图时，封面与内页必须靠大字号排版对比、1px 精密网格线、克制留白、真实结构化信息面板/数据指标卡/精准扁平架构图建立顶级设计院/发布会质感，宁可克制留白也绝不凑廉价装饰图形。';

export const VISUAL_STYLE_PRESETS: VisualStylePreset[] = [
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
    promptHint: `【视觉风格预设：极简棚拍白 Studio Glass（Apple Keynote / Stripe 级质感）】纯白至极浅冷灰白底（#FFFFFF → #F4F7FB），表面采用极净纯白/微磨砂卡片（rgba(255,255,255,0.92) + 1px solid rgba(15,23,42,0.08) 细边框 + 极克制自然投影），深碳黑特大无衬线主标题（#0F172A，字距 -0.025em），钴蓝（#1D4ED8）仅用于章节序号、1–2px 细装饰线与核心数据高亮。封面采用非对称编辑排版（左栏大标题与副标 + 右栏克制的目录索引/核心元数据卡或极细几何线条切片），留白充沛。${ANTI_CARTOON_RULE}`,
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
    promptHint: `【视觉风格预设：瑞士现代网格 Swiss Editorial（麦肯锡 / 瑞士国际主义画册风）】纯白或极浅灰底（#FAFAFA），全程使用 1px solid #E5E7EB 精密栅格细线划分信息区块，特大粗黑无衬线主标题（46–58px，#0A0A0A，紧凑行高）搭配超大等宽页码/编号（01 / 02），瑞士红（#DC2626）仅作为 3px 强调竖条或核心结论数字点缀；零渐变、零厚重阴影、零圆润花哨气泡，纯粹以字号阶梯、表格矩阵与留白节奏取胜。${ANTI_CARTOON_RULE}`,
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
    promptHint: `【视觉风格预设：曜石发布会 Obsidian Keynote（Apple / Linear 暗黑旗舰风）】极深曜石黑至暗石板底（#090D16 → #0F172A），仅允许一处极克制顶部环境微光（opacity ≤ 0.12），纯白特大主标题（#F8FAFC）配冷灰副标（#94A3B8），内容采用精密 Bento 网格卡片（background: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.09); border-radius: 10px），天青（#38BDF8）仅用于特大等宽关键指标与 1px 细高亮线。绝不画赛博朋克发光方塔或悬浮节点球。${ANTI_CARTOON_RULE}`,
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
    promptHint: `【视觉风格预设：编辑部森林 Monocle Forest（权威政企白皮书 / Monocle 杂志风）】温润青白纸感底（#FAFBF9 → #EEF4F0），深墨绿主色（#065F46）搭配深碳黑正文（#0F172A），用 1px 极细横纵分割线与干净白底卡片构建严谨分栏，核心结论用左侧 3px 深墨绿竖线引用块突出，整体庄重克制、印刷级排版质感。${ANTI_CARTOON_RULE}`,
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
    promptHint: `【视觉风格预设：精密建筑蓝图 Architectural Grid（顶级工程设计院 / Stripe Docs 架构风）】冷白底（#F8FAFC）叠加极淡 40px 坐标细线（rgba(15,23,42,0.035)），小圆角（6px）纯白模块卡 + 1px solid #CBD5E1 利落描边，深钴蓝（#1E40AF）与钛灰（#334155）区分系统层级，大量使用等宽编号（L1 / L2 / 01）、严谨扁平分层泳道图与精准连线箭头，绝不画卡通立体积木。${ANTI_CARTOON_RULE}`,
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
    promptHint: `【视觉风格预设：暖砂策展画廊 Warm Atelier（高端设计事务所 / 策展画册风）】暖象牙宣纸底（#FBF8F3 → #F3EDE3），墨黑标题（#1C1917）配赤陶琥珀色（#B45309）极细分割线与章节标号，卡片用极简暖灰 1px 细边框白底（#FFFFFF），保持 35%–45% 呼吸感留白，依靠典雅的版面比例与字重对比呈现温润高级质感。${ANTI_CARTOON_RULE}`,
  },
];
