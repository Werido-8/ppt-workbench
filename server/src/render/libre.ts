// 用 LibreOffice + poppler 把 pptx 渲染成 PNG（用于预览/视觉评审）；缺少工具时优雅降级
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pexec = promisify(execFile);

export async function isLibreOfficeAvailable(): Promise<boolean> {
  try {
    await pexec('soffice', ['--version'], { timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

export async function renderPptxToPngs(
  pptx: Buffer,
  opts: { dpi?: number; timeoutMs?: number; maxPages?: number } = {},
): Promise<{ ok: true; pages: Buffer[] } | { ok: false; error: string }> {
  const dpi = opts.dpi ?? 60;
  const timeout = opts.timeoutMs ?? 90_000;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'pptw-render-'));
    const input = join(dir, 'deck.pptx');
    await writeFile(input, pptx);
    // 独立的用户配置目录，避免并发调用互相锁死
    const profile = `file://${join(dir, 'profile')}`;
    try {
      await pexec('soffice', [`-env:UserInstallation=${profile}`, '--headless', '--convert-to', 'pdf', '--outdir', dir, input], { timeout });
    } catch (e) {
      return { ok: false, error: `soffice 转换失败: ${errMsg(e)}` };
    }
    const pdf = join(dir, 'deck.pdf');
    const args = ['-png', '-r', String(dpi)];
    if (opts.maxPages) args.push('-l', String(opts.maxPages));
    try {
      await pexec('pdftoppm', [...args, pdf, join(dir, 'page')], { timeout });
    } catch (e) {
      return { ok: false, error: `pdftoppm 转换失败: ${errMsg(e)}` };
    }
    const files = (await readdir(dir)).filter((f) => /^page-\d+\.png$/.test(f));
    files.sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10));
    if (!files.length) return { ok: false, error: '未生成任何页面图片' };
    const pages = await Promise.all(files.map((f) => readFile(join(dir!, f))));
    return { ok: true, pages };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function errMsg(e: unknown): string {
  const err = e as NodeJS.ErrnoException & { killed?: boolean };
  if (err.code === 'ENOENT') return '命令不存在（未安装）';
  if (err.killed) return '超时';
  return err.message ?? String(e);
}
