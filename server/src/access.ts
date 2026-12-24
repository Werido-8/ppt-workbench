/**
 * 谁能看、谁能改，全部在这里判断：
 * - 项目：本人和管理员可读写；内置案例所有人可以看封面、放映、复制，不能改原稿；
 * - 模板：没有归属的是默认模板，所有人可用、只有管理员能改；有归属的只有本人和管理员可见；
 *   下架的默认模板不再列出，但仍可读取，用它做过的演示不受影响；
 * - 一份稿件只能引用它的主人看得到的素材和模板，避免借引用读到别人的文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Template } from '@pptw/core';
import { ASSET_DIR } from './config';
import { Projects, TemplateOwners } from './db';
import { getNativeTemplatePptxPath, getTemplate, listTemplates } from './registry';
import { Users, type User } from './users';

type Viewer = Pick<User, 'id' | 'role'>;
const isAdmin = (u: Viewer) => u.role === 'admin';

export function canEditProject(u: Viewer, projectId: string): boolean {
  const p = Projects.access(projectId);
  return !!p && (isAdmin(u) || p.ownerId === u.id);
}

export function canReadTemplate(u: Viewer, templateId: string): boolean {
  const owner = TemplateOwners.get(templateId);
  return !owner || owner === u.id || isAdmin(u) || TemplateOwners.isRetired(templateId);
}

/** 可以修改已有模板，或占用一个还没人用过的 id 新建 */
export function canWriteTemplate(u: Viewer, templateId: string): boolean {
  if (isAdmin(u)) return true;
  const owner = TemplateOwners.get(templateId);
  if (owner) return owner === u.id;
  // 没有归属但留有文件：是默认模板，或默认模板删除后还被旧稿引用的素材，都不能被别人占用
  return !getTemplate(templateId) && !getNativeTemplatePptxPath(templateId) && !fs.existsSync(path.join(ASSET_DIR, `tpl-${templateId}`));
}

const TPL_DIR = /^tpl-(.+)$/;

/** /assets/<dir>/<file> 能不能看 */
export function canReadAsset(u: Viewer, dir: string, file: string): boolean {
  const tpl = TPL_DIR.exec(dir);
  if (tpl) return canReadTemplate(u, tpl[1]);
  const p = Projects.access(dir);
  if (!p) return false;
  return isAdmin(u) || p.ownerId === u.id || (p.isCase && Projects.canvasUses(dir, `/assets/${dir}/${file}`));
}

/** 项目主人；启用账号前的旧项目没有主人，按管理员处理 */
export function projectOwner(projectId: string): Viewer | null {
  const p = Projects.access(projectId);
  if (!p) return null;
  return (p.ownerId ? Users.get(p.ownerId) : null) ?? { id: '', role: 'admin' };
}

/** 稿件里引用素材：指向已删除项目的死链接放行，前提是磁盘上确实没有文件 */
function mayReferenceAsset(owner: Viewer, dir: string, file: string): boolean {
  return canReadAsset(owner, dir, file) || (!TPL_DIR.test(dir) && !Projects.access(dir) && !fs.existsSync(path.join(ASSET_DIR, dir)));
}

/** 检查提交的内容，返回第一处越权引用的说明；没有问题返回 null */
export function findForeignRef(owner: Viewer, body: unknown): string | null {
  if (isAdmin(owner)) return null;
  const seen = new Set<string>();
  const stack: unknown[] = [body];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') {
      if (!v.includes('/assets/')) continue;
      for (const m of v.matchAll(/\/assets\/+([^\s"'<>()\\?#&]*)/g)) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const parts = m[1].split('/');
        if (parts.length < 2) continue;
        if (parts.some((x) => x === '..' || x === '.') || !mayReferenceAsset(owner, parts[0], parts.slice(1).join('/'))) return '引用了没有权限的素材';
      }
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push(x);
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if ((k === 'templateId' || k === 'nativeTemplateId' || k === 'baseTemplateId') && typeof x === 'string' && !canReadTemplate(owner, x)) return '模板不存在';
        stack.push(x);
      }
    }
  }
  return null;
}

/** 这份稿件的主人能用的模板。让 AI 或规则挑模板时用它，不能拿全量列表 */
export function templatesForProject(projectId: string): Template[] {
  const owner = projectOwner(projectId);
  return listTemplates().filter((t) => [null, owner?.id].includes(TemplateOwners.get(t.id)));
}
