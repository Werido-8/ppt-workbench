/** 不进入编辑页，直接下载一个项目；进度播报给桌面宠物「页仔」 */
import { api, type ProjectSummary } from './api';
import { convertHtmlSlidesToDeck } from './canvas/htmlToDeck';
import { buildStandaloneExportHtml } from './canvas/iframeShell';
import { petTaskDone, petTaskError, petTaskStart } from './components/petStore';
import { toastError } from './ui';

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function downloadProject(p: ProjectSummary, format: 'pptx' | 'html') {
  const task = `export-${p.id}`;
  const label = format === 'pptx' ? ' PPTX' : '网页版';
  petTaskStart(task, `导出${label}`, p.title.slice(0, 24), null);
  try {
    let out: { blob: Blob; filename: string; warning?: string };
    if (p.isHtmlCanvas) {
      const deck = (await api.project(p.id)).htmlDeck;
      if (!deck?.html) throw new Error('这个演示还没有生成页面');
      const title = deck.title || p.title;
      out =
        format === 'pptx'
          ? await api.exportCustomDeckPptx(p.id, await convertHtmlSlidesToDeck(deck.html, deck.headCss, { projectId: p.id, title, notes: deck.notes }), title)
          : {
              blob: new Blob([buildStandaloneExportHtml(deck.html, deck.headCss, title, false)], { type: 'text/html;charset=utf-8' }),
              filename: `${title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.html`,
            };
    } else {
      out = await api.exportProjectPptx(p.id, p.title);
    }
    saveBlob(out.blob, out.filename);
    petTaskDone(task, format === 'pptx' ? 'PPTX 已下载' : '网页版已下载', out.warning ? `${out.filename}（${out.warning}）` : out.filename);
  } catch (e) {
    petTaskError(task, `导出${label}`, (e as Error).message);
    toastError(e);
  }
}
