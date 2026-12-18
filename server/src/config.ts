import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');
export const SERVER_DIR = path.resolve(import.meta.dirname, '..');
export const DATA_DIR = path.join(SERVER_DIR, 'data');

// 本地 .env（只在服务端读取；密钥从不下发到浏览器）
for (const f of [path.join(ROOT, '.env'), path.join(SERVER_DIR, '.env')]) {
  if (fs.existsSync(f)) process.loadEnvFile(f);
}

export const STORAGE_DIR = path.resolve(process.env.PPTW_STORAGE_DIR || path.join(SERVER_DIR, 'storage'));
export const ASSET_DIR = path.join(STORAGE_DIR, 'assets');
export const USER_TEMPLATE_DIR = path.join(STORAGE_DIR, 'templates');
export const USER_PIPELINE_DIR = path.join(STORAGE_DIR, 'pipelines');
export const RENDER_DIR = path.join(STORAGE_DIR, 'renders');
for (const d of [STORAGE_DIR, ASSET_DIR, USER_TEMPLATE_DIR, USER_PIPELINE_DIR, RENDER_DIR]) fs.mkdirSync(d, { recursive: true });

export const PORT = Number(process.env.PORT || 8787);
export const HOST = process.env.HOST || '127.0.0.1';
/** 设置后，/api、/assets、/renders 都需要令牌（x-access-token 头或 pptw_token Cookie） */
export const ACCESS_TOKEN = process.env.PPTW_ACCESS_TOKEN || '';
export const MAX_UPLOAD_MB = Number(process.env.PPTW_MAX_UPLOAD_MB || 30);

export const MODEL_CONFIG_FILE = process.env.PPTW_MODEL_CONFIG
  ? path.resolve(process.env.PPTW_MODEL_CONFIG)
  : fs.existsSync(path.join(ROOT, 'config/models.json'))
  ? path.join(ROOT, 'config/models.json')
  : path.join(ROOT, 'config/models.example.json');
