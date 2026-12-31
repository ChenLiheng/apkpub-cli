import type { ZodSchema } from 'zod';
import type { ApkInfo } from '../apk/ApkParser.js';

/** 审核状态 */
export type ReviewState = 'online' | 'reviewing' | 'rejected' | 'unknown';

/** 市场信息 */
export interface MarketInfo {
  reviewState: ReviewState;
  enableSubmit: boolean;
  lastVersionCode: number;
  lastVersionName: string;
  /** 市场接口不提供线上版本号时为 true：跳过本地版本校验，由市场服务端校验 */
  versionUnavailable?: boolean;
}

/** 上传结果 */
export interface UploadResult {
  downloadUrl?: string;
  message?: string;
}

/** 上传上下文 */
export interface UploadContext {
  apkInfo: ApkInfo;
  filePath: string;
  desc: string;
  config: Record<string, unknown>;
  dryRun?: boolean;
  onProgress: (p: { step: string; percent?: number }) => void;
  signal: AbortSignal;
}

/** 市场状态查询选项 */
export interface MarketStateOptions {
  /** 新任务预检不复用上一次发布的市场状态 */
  refresh?: boolean;
  signal?: AbortSignal;
}

/** 渠道接口 */
export interface Channel {
  name: string;
  label: string;
  type: 'market' | 'custom';
  fileNameIdentify: string;
  credentialSchema: ZodSchema;
  /** 查询线上状态与版本；signal 用于响应取消 */
  getMarketState?(
    appId: string,
    config: Record<string, unknown>,
    options?: MarketStateOptions,
  ): Promise<MarketInfo | undefined>;
  /** 使用实际 APK 元数据执行无副作用的发布预检 */
  preflight?(ctx: Pick<UploadContext, 'apkInfo' | 'filePath' | 'config'>): void | Promise<void>;
  upload(ctx: UploadContext): Promise<UploadResult>;
  /** 预检凭证（doctor 用） */
  validateCredentials?(config: Record<string, unknown>): Promise<void>;
}
