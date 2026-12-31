import { submitOnce } from '../submit.js';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import type { Channel, MarketInfo, ReviewState, UploadContext } from '../Channel.js';
import {
  assertSafeUrl,
  createHttpClient,
  ensureJsonObject,
  withRetry,
  QUERY_TIMEOUT_MS,
} from '../../utils/http.js';
import { fileMd5 } from '../../utils/files.js';
import { signSortedParams } from '../../signers/hmac.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';

/** 腾讯应用开放平台（应用宝）开发者 API */
const BASE_URL = 'https://p.open.qq.com/open_file/developer_api';
/** APK 上传超时（大包上传耗时较长） */
const UPLOAD_TIMEOUT_MS = 600_000;

const credSchema = z.object({
  /** 开放平台主账号 user_id（子账号不可用） */
  user_id: z.string().min(1),
  /** 账号管理 → API 发布接口 申请开通后分配的密钥 */
  access_secret: z.string().min(1),
  /** 应用宝 app_id（应用须已在后台手动上架） */
  app_id: z.string().min(1),
  /** 仅含 64 位 so 的 APK 设为 true，按 64 位包提交 */
  apk64_only: z.string().optional(),
});

type YybCreds = z.infer<typeof credSchema>;

// 审核状态响应（宽松解析：仅约束依赖字段，其余透传）
const auditStatusSchema = z
  .object({
    audit_status: z.coerce.number().optional(),
    audit_reason: z.string().optional(),
  })
  .loose();

/** 生成带公共参数与签名的表单：按 key 排序 k=v 以 & 拼接，HMAC-SHA256(access_secret) 十六进制 */
export function buildYybForm(params: Record<string, string>, creds: Pick<YybCreds, 'user_id' | 'access_secret'>): URLSearchParams {
  const all: Record<string, string> = {
    ...params,
    user_id: creds.user_id,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  // 空值不参与签名也不发送，与服务端「不变更则不填」的约定一致
  for (const k of Object.keys(all)) {
    if (all[k] === '') delete all[k];
  }
  all.sign = signSortedParams(all, creds.access_secret);
  return new URLSearchParams(all);
}

async function postYyb(
  apiPath: string,
  params: Record<string, string>,
  creds: YybCreds,
  step: string,
  options: { signal?: AbortSignal; timeout?: number; errorCode?: ErrorCode } = {},
): Promise<Record<string, any>> {
  const client = createHttpClient({ signal: options.signal, timeout: options.timeout ?? QUERY_TIMEOUT_MS });
  // 签名含时间戳，每次请求（含重试）重新生成
  const request = {
    method: 'POST', url: `${BASE_URL}${apiPath}`, data: buildYybForm(params, creds).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  };
  const resp = apiPath === '/update_app'
    ? await submitOnce('yyb', client, request, 'ret')
    : await client.request(request);
  const data = ensureJsonObject(resp.data, { channel: 'yyb', step, status: resp.status });
  const ret = Number(data.ret ?? -1);
  if (ret !== 0) {
    throw new ApkpubError({
      code: options.errorCode ?? ErrorCode.CHANNEL_UPLOAD_FAILED,
      channel: 'yyb',
      step,
      message: `${step}失败: [${data.ret ?? '?'}] ${data.msg ?? data.message ?? '未知错误'}`,
      retryable: false,
    });
  }
  return data;
}

/** 审核状态映射：0=无提交 1=审核中 2=驳回 3=通过 8=撤回 */
function mapAuditStatus(status: number | undefined): { reviewState: ReviewState; enableSubmit: boolean } {
  switch (status) {
    case 1:
      return { reviewState: 'reviewing', enableSubmit: false };
    case 2:
      return { reviewState: 'rejected', enableSubmit: true };
    case 0:
    case 3:
    case 8:
      return { reviewState: 'online', enableSubmit: true };
    default:
      return { reviewState: 'unknown', enableSubmit: true };
  }
}

async function uploadToCos(
  preSignUrl: string,
  filePath: string,
  onProgress: (p: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  assertSafeUrl(preSignUrl, '上传地址', { allowHttp: true, warnOnHttp: true });
  const client = createHttpClient({ timeout: UPLOAD_TIMEOUT_MS, signal });
  // 流式上传避免整包读入内存；显式带 Content-Length 满足 COS 预签名 PUT 的长度校验
  const contentLength = fs.statSync(filePath).size;
  const resp = await client.put(preSignUrl, fs.createReadStream(filePath), {
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(contentLength) },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    onUploadProgress: (e) => {
      const total = e.total ?? contentLength;
      if (total) onProgress(Math.round((e.loaded / total) * 100));
    },
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_UPLOAD_FAILED,
      channel: 'yyb',
      step: 'uploading',
      message: `上传APK到COS失败 HTTP ${resp.status}`,
      retryable: resp.status >= 500,
    });
  }
}

export const yybChannel: Channel = {
  name: 'yyb',
  label: '应用宝',
  type: 'market',
  fileNameIdentify: 'YYB',
  credentialSchema: credSchema,
  async getMarketState(appId, config, options): Promise<MarketInfo> {
    const creds = credSchema.parse(config);
    const signal = options?.signal;
    return withRetry(async () => {
      const data = auditStatusSchema.parse(
        await postYyb('/query_app_update_status', { pkg_name: appId, app_id: creds.app_id }, creds, '查询审核状态', {
          signal,
          errorCode: ErrorCode.CHANNEL_STATE_FAILED,
        }),
      );
      return {
        ...mapAuditStatus(data.audit_status),
        // 应用宝开放 API 不返回线上版本号：跳过本地版本校验，由服务端校验 versionCode
        lastVersionCode: 0,
        lastVersionName: '',
        versionUnavailable: true,
      };
    }, { signal });
  },
  async validateCredentials(config) {
    credSchema.parse(config);
  },
  async upload(ctx: UploadContext) {
    const creds = credSchema.parse(ctx.config);
    const { signal } = ctx;
    const pkgName = ctx.apkInfo.applicationId;
    const fileName = path.basename(ctx.filePath);

    ctx.onProgress({ step: 'getUploadInfo' });
    const uploadInfo = await withRetry(
      () =>
        postYyb(
          '/get_file_upload_info',
          { pkg_name: pkgName, app_id: creds.app_id, file_type: 'apk', file_name: fileName },
          creds,
          '获取上传信息',
          { signal },
        ),
      { signal },
    );
    const preSignUrl = uploadInfo.pre_sign_url;
    const serialNumber = uploadInfo.serial_number;
    if (typeof preSignUrl !== 'string' || !preSignUrl || typeof serialNumber !== 'string' || !serialNumber) {
      throw new ApkpubError({
        code: ErrorCode.CHANNEL_UPLOAD_FAILED,
        channel: 'yyb',
        step: '获取上传信息',
        message: '获取上传信息失败: 响应中缺少 pre_sign_url 或 serial_number',
        retryable: false,
      });
    }

    ctx.onProgress({ step: 'uploading', percent: 0 });
    await withRetry(
      () => uploadToCos(preSignUrl, ctx.filePath, (percent) => ctx.onProgress({ step: 'uploading', percent }), signal),
      { signal },
    );
    const md5 = await fileMd5(ctx.filePath);

    ctx.onProgress({ step: 'submit' });
    // 标志位取值 1=是 2=否（无 0）；仅含 64 位 so 的包须走 apk64 分支，否则服务端解析校验失败
    const apkParams: Record<string, string> =
      creds.apk64_only?.trim().toLowerCase() === 'true'
        ? { apk32_flag: '2', apk64_flag: '1', apk64_file_serial_number: serialNumber, apk64_file_md5: md5 }
        : { apk32_flag: '1', apk32_file_serial_number: serialNumber, apk32_file_md5: md5 };
    // 提交更新非幂等，不做重试
    await postYyb(
      '/update_app',
      {
        pkg_name: pkgName,
        app_id: creds.app_id,
        // 1=审核通过后立即发布
        deploy_type: '1',
        ...apkParams,
        feature: ctx.desc,
      },
      creds,
      '提交更新',
      { signal, timeout: 120_000 },
    );
    ctx.onProgress({ step: 'done', percent: 100 });
    return { message: '提交成功，等待审核' };
  },
};
