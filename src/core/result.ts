import { ErrorCode, toApkpubError } from '../errors/ApkpubError.js';

/** 渠道执行状态 */
export type ChannelStatus = 'success' | 'failed' | 'skipped' | 'dry_run';

/** 单渠道结果 */
export interface ChannelResult {
  name: string;
  label: string;
  status: ChannelStatus;
  retryable?: boolean;
  downloadUrl?: string;
  error?: {
    code: string;
    message: string;
    step?: string;
    retryable: boolean;
  };
}

/** 聚合结果 JSON schema */
export interface PublishResult {
  ok: boolean;
  dryRun: boolean;
  results: ChannelResult[];
  summary: {
    total: number;
    success: number;
    failed: number;
    skipped: number;
  };
}

/** 退出码约定 */
export enum ExitCode {
  SUCCESS = 0,
  INVALID_ARGUMENT = 2,
  VERSION_CHECK_FAILED = 3,
  PARTIAL_FAILURE = 4,
  ALL_FAILED = 5,
  INTERNAL = 1,
  /** 用户取消：确认提示选择「否」，或再次 Ctrl+C 强制退出 */
  CANCELLED = 130,
}

export function aggregateResults(results: ChannelResult[], dryRun = false): PublishResult {
  let success = 0;
  let failed = 0;
  let skipped = 0;
  for (const r of results) {
    if (r.status === 'success' || r.status === 'dry_run') success++;
    else if (r.status === 'failed') failed++;
    else if (r.status === 'skipped') skipped++;
  }
  const ok = failed === 0;
  return {
    ok,
    dryRun,
    results,
    summary: { total: results.length, success, failed, skipped },
  };
}

export function getExitCode(result: PublishResult): ExitCode {
  if (result.ok) return ExitCode.SUCCESS;
  const { success, failed } = result.summary;
  if (failed > 0 && success > 0) return ExitCode.PARTIAL_FAILURE;
  if (failed > 0 && success === 0) {
    const versionErrors = result.results.every((r) => r.error?.code === ErrorCode.VERSION_TOO_LOW);
    if (versionErrors && failed === result.results.length) return ExitCode.VERSION_CHECK_FAILED;
    return ExitCode.ALL_FAILED;
  }
  return ExitCode.INTERNAL;
}

export function channelResultFromError(name: string, label: string, err: unknown): ChannelResult {
  // 非 ApkpubError 包装为 INTERNAL，消息取 err.message，避免出现「Error: 」前缀
  const apkErr = toApkpubError(err);
  return {
    name,
    label,
    status: 'failed',
    retryable: apkErr.retryable,
    error: {
      code: apkErr.code,
      message: apkErr.message,
      step: apkErr.step,
      retryable: apkErr.retryable,
    },
  };
}
