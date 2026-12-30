import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';

export interface TemplateContext {
  appId: string;
  versionName: string;
  versionCode: number;
  fileName: string;
  objectKey?: string;
}

const PLACEHOLDER_RE = /\{([^{}]*)\}|[{}]/g;

/** 渲染模板占位符 */
export function renderTemplate(template: string, ctx: TemplateContext): string {
  const map: Record<string, string | number | undefined> = {
    appId: ctx.appId,
    versionName: ctx.versionName,
    versionCode: ctx.versionCode,
    fileName: ctx.fileName,
    objectKey: ctx.objectKey,
  };
  const rendered = template.replace(PLACEHOLDER_RE, (_, key: string | undefined) => {
    if (!key || !Object.hasOwn(map, key) || map[key] === undefined) {
      throw new ApkpubError({
        code: ErrorCode.INVALID_ARGUMENT,
        message: '模板包含未知或当前不可用的占位符',
        retryable: false,
      });
    }
    return String(map[key]);
  });
  return sanitizePath(rendered);
}

/** 防止路径穿越 */
export function sanitizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  if (normalized.includes('..') || normalized.startsWith('/')) {
    throw new ApkpubError({
      code: ErrorCode.INVALID_ARGUMENT,
      message: '路径模板包含非法字符，不能包含 .. 或以 / 开头',
      retryable: false,
    });
  }
  return normalized.replace(/^\/+/, '');
}
