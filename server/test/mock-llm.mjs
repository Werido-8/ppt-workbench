/**
 * 测试替身：OpenAI 兼容的模拟模型服务（仅用于验证模型调用链路、JSON 解析、范围校验）。
 * 它不是 AI：按系统提示词关键字返回固定结构的结果，并故意夹带一个越界操作，验证服务端会拒绝。
 * 用法：node test/mock-llm.mjs [port]
 */
import http from 'node:http';
const port = Number(process.argv[2] ?? 8911);
const calls = [];
function reply(messages) {
  const sys = messages.find((m) => m.role === 'system')?.content ?? '';
  const user = messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
  if (sys.includes('内容策划专家')) {
    const topic = (user.match(/主题：(.*)/) ?? [])[1] ?? '测试主题';
    return JSON.stringify({ title: topic, slides: [
      { layout: 'cover', title: topic, subtitle: '模拟模型生成', meta: '测试部门' },
      { layout: 'agenda', title: '目录', items: [{ title: '背景' }, { title: '方案' }, { title: '计划' }] },
      { layout: 'cards', title: '三项核心问题', items: [{ title: '数据分散', body: '多个系统各自维护台账' }, { title: '响应慢', body: '故障定位依赖人工经验' }, { title: '难沉淀', body: '经验难以复用' }], notes: '模拟讲稿' },
      { layout: 'process', title: '四步实施路径', items: [{ title: '汇聚', body: '统一数据' }, { title: '分析', body: '辅助研判' }, { title: '闭环', body: '工单闭环' }, { title: '优化', body: '持续迭代' }] },
      { layout: 'kpi', title: '阶段目标', items: [{ title: '接入站点', value: '45 个', body: '来源：需求文档' }, { title: '试点模型', value: '3 个' }] },
      { layout: 'two-column', title: '现状与目标', left: { heading: '现状', bullets: ['人工汇总', '分散查询'] }, right: { heading: '目标', bullets: ['自动报表', '统一入口'] } },
      { layout: 'closing', title: '谢谢' },
    ] });
  }
  if (sys.includes('视觉设计师')) {
    return '```json\n' + JSON.stringify({ baseTemplateId: 'business', theme: { name: '深蓝商务', colors: { primary: '123B6D', secondary: '2F6FB3', accent: 'D2882C', background: 'FFFFFF', surface: 'F1F4F8', text: '1B2635', textMuted: '5E6B7A', line: 'D9DFE7' }, fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' } }, style: { titleAccent: 'bar', titleColor: 'primary', coverStyle: 'band', cardStyle: 'outline', cardRadius: 4, sectionStyle: 'tint' }, reason: '按描述采用深蓝商务风' }) + '\n```';
  }
  if (sys.includes('PPT 编辑助手')) {
    const sel = user.match(/选中元素（可修改）：\n([\s\S]*?)\n同页其他元素/);
    if (sel) {
      const els = JSON.parse(sel[1]);
      const sid = (user.match(/当前页面 id：([A-Za-z0-9_]+)/) ?? [])[1];
      const ops = els.filter((e) => e.text !== undefined).map((e) => ({ op: 'update_element', slideId: sid, elementId: e.id, set: { text: `${e.text}（已润色）`, style: { bold: true } } }));
      ops.push({ op: 'update_element', slideId: sid, elementId: 'e_not_selected', set: { text: '越界修改' } });
      return JSON.stringify({ summary: `润色了 ${ops.length - 1} 个元素的文字`, ops });
    }
    const cur = user.match(/当前页面（第 \d+ 页）：\n([\s\S]*?)\n该页的内容提取/);
    if (cur) {
      const slide = JSON.parse(cur[1]);
      const content = JSON.parse(user.match(/该页的内容提取（relayout_slide 可在此基础上修改）：\n(.*)/)[1]);
      const bullets = content.bullets ?? (content.items ?? []).map((i) => i.title + '：' + (i.body ?? ''));
      return JSON.stringify({ summary: '本页改为流程版式', ops: [{ op: 'relayout_slide', slideId: slide.id, content: { ...content, layout: 'process', items: (content.items ?? bullets.map((b) => ({ title: b.slice(0, 6), body: b }))).slice(0, 5), bullets: undefined } }] });
    }
    if (user.includes('非法主题')) return JSON.stringify({ summary: '尝试非法主题', ops: [{ op: 'update_theme', set: { colors: { primary: 'red' } } }, { op: 'update_theme', set: { colors: { accent: 'E0A030' } } }] });
    return JSON.stringify({ summary: '整体主色改为深蓝', ops: [{ op: 'update_theme', set: { colors: { primary: '123B6D' } } }] });
  }
  if (sys.includes('资料分析')) return '### 资料要点（模拟）\n- 2025 年故障 132 次（来源：ref.md）';
  if (sys.includes('评审')) return '## 总评（模拟）\n结构清晰。';
  return '# 汇报需求说明（模拟模型输出）\n- 受众：领导';
}
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(404); return res.end('{}'); }
    const b = JSON.parse(body);
    if (req.headers.authorization !== 'Bearer test-key') { res.writeHead(401); return res.end('{"error":"bad key"}'); }
    const content = reply(b.messages);
    calls.push({ model: b.model, sys: b.messages[0].content.slice(0, 30) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
}).listen(port, '127.0.0.1', () => console.log('mock llm on', port));
