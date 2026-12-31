import { submitOnce } from '../submit.js';
import { z } from 'zod';
import path from 'node:path';
import FormData from 'form-data';
import type { Channel, UploadContext } from '../Channel.js';
import { createHttpClient, ensureJsonObject, withRetry, QUERY_TIMEOUT_MS } from '../../utils/http.js';
import { fileSha256 } from '../../utils/files.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';
import { createReadStream } from 'node:fs';
import { TokenCache } from '../tokenCache.js';

const tokenCache = new TokenCache();

const BASE_URL = 'https://appmarket-openapi-drcn.cloud.honor.com';
const TOKEN_URL = 'https://iam.developer.honor.com/auth/token';
/** APK 文件上传超时（大包上传耗时较长） */
const UPLOAD_TIMEOUT_MS = 600_000;

const credSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

// 荣耀当前版本信息响应（宽松解析：仅约束依赖字段，其余透传）
const releaseInfoSchema = z
  .object({
    auditResult: z.coerce.number().optional(),
    versionCode: z.coerce.number().optional(),
    versionName: z.coerce.string().optional(),
  })
  .loose();

async function getToken(clientId: string, clientSecret: string, signal?: AbortSignal): Promise<string> {
  const client = createHttpClient({ signal, timeout: QUERY_TIMEOUT_MS });
  const resp = await client.post(
    TOKEN_URL,
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
    }).toString(),
    { headers: { 'content-type': 'application/x-www-form-urlencoded' } },
  );
  if (resp.data?.access_token) return resp.data.access_token as string;
  throw new ApkpubError({
    code: ErrorCode.CHANNEL_AUTH_FAILED,
    channel: 'honor',
    step: 'getToken',
    message: `获取 token 失败 (HTTP ${resp.status})`,
    // 网关 5xx 可重试，凭证错误等 4xx 不重试
    retryable: resp.status >= 500,
  });
}

/** 获取 token（带缓存），getMarketState 与 upload 共用 */
function getCachedToken(clientId: string, clientSecret: string, signal?: AbortSignal): Promise<string> {
  // 共享的 token 请求不绑定调用方信号，避免一个调用方取消导致其他等待者一起失败；signal 只控制本调用方的等待
  return tokenCache.get(clientId, clientSecret, () => getToken(clientId, clientSecret), signal);
}

/** 执行使用 token 的操作；失败时清除缓存的 token（可能已被吊销），下次重试重新获取 */
async function withTokenInvalidation<T>(creds: { client_id: string; client_secret: string }, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    tokenCache.invalidate(creds.client_id, creds.client_secret);
    throw err;
  }
}

async function getAppId(token: string, packageName: string, signal?: AbortSignal): Promise<string> {
  const client = createHttpClient({ signal, timeout: QUERY_TIMEOUT_MS });
  const resp = await client.get(`${BASE_URL}/openapi/v1/publish/get-app-id`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { pkgName: packageName },
  });
  const list = checkHonorResult(resp.data, 'getAppId', resp.status).data ?? [];
  if (!list.length) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_STATE_FAILED,
      channel: 'honor',
      message: `未找到包名 ${packageName}`,
      retryable: false,
    });
  }
  return list[0].appId;
}

/**
 * 解析 get-file-upload-url 响应：荣耀返回的 objectId 是 64 位整数（laiBao 用 Long 接收），
 * 超出 JS 安全整数范围，直接 JSON.parse 会丢失末位精度。解析前先把 objectId 的数字字面量改成字符串。
 */
export function parseUploadUrlResponse(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const text = raw.replace(/("objectId"\s*:\s*)(-?\d+)(?=\s*[,}\]])/g, '$1"$2"');
  try {
    return JSON.parse(text);
  } catch {
    return raw;
  }
}

/**
 * 构造绑定 APK 请求体：objectId 为纯数字时按 JSON 数字原样输出（与 laiBao 的 Long 序列化一致），
 * 避免经 number 转换丢失精度；非纯数字时按字符串序列化。
 */
export function buildBindFileBody(objectId: unknown): string {
  const id = String(objectId ?? '');
  const literal = /^-?\d+$/.test(id) ? id : JSON.stringify(id);
  // 绑定字段名必须是 bindingFileList（对照 laiBao HonorBindApkFile.kt）；
  // 用 fileInfoList 时荣耀返回 code 0 但不绑定，后续 submit 报 30036 APK file not bound
  return `{"bindingFileList":[{"objectId":${literal}}]}`;
}

/** 校验荣耀业务返回码，返回已校验的响应对象 */
function checkHonorResult(raw: unknown, action: string, status?: number): Record<string, any> {
  const data = ensureJsonObject(raw, { channel: 'honor', step: action, status });
  if (data.code !== 0) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_UPLOAD_FAILED,
      channel: 'honor',
      step: action,
      // 荣耀的失败文案字段是 msg（部分接口用 message），两者都读，避免只剩裸错误码
      message: data.message ?? data.msg ?? `荣耀 API 失败: code=${data.code}`,
      retryable: false,
    });
  }
  return data;
}

export const honorChannel: Channel = {
  name: 'honor',
  label: '荣耀',
  type: 'market',
  fileNameIdentify: 'HONOR',
  credentialSchema: credSchema,
  async getMarketState(appId, config, options) {
    const creds = credSchema.parse(config);
    const signal = options?.signal;
    // 只读查询，网络抖动时整体重试
    return withRetry(
      () =>
        withTokenInvalidation(creds, async () => {
          const token = await getCachedToken(creds.client_id, creds.client_secret, signal);
          const honorAppId = await getAppId(token, appId, signal);
          const client = createHttpClient({ signal, timeout: QUERY_TIMEOUT_MS });
          // 线上正式版本：get-app-detail 的 releaseInfo（get-app-current-release 返回的可能是未提交草稿）
          const detailResp = await client.get(`${BASE_URL}/openapi/v1/publish/get-app-detail`, {
            headers: { Authorization: `Bearer ${token}` },
            params: { appId: honorAppId },
          });
          checkHonorResult(detailResp.data, 'getAppInfo');
          const releaseInfo = detailResp.data?.data?.releaseInfo ?? {};
          // 当前管线状态（草稿/审核中/上线）
          const resp = await client.get(`${BASE_URL}/openapi/v1/publish/get-app-current-release`, {
            headers: { Authorization: `Bearer ${token}` },
            params: { appId: honorAppId },
          });
          checkHonorResult(resp.data, 'getReviewState');
          const data = releaseInfoSchema.parse(resp.data?.data ?? {});
          // releaseId 为 null 说明是未提交草稿（曾上传但未提交审核），不算审核状态
          const isDraft = data.releaseId == null;
          const reviewState = isDraft
            ? 'unknown'
            : data.auditResult === 0
              ? 'reviewing'
              : data.auditResult === 1
                ? 'online'
                : data.auditResult === 2
                  ? 'rejected'
                  : 'unknown';
          return {
            reviewState,
            enableSubmit: true,
            lastVersionCode: Number(releaseInfo.versionCode ?? 0),
            lastVersionName: String(releaseInfo.versionName ?? '0'),
          };
        }),
      { signal },
    );
  },
  async validateCredentials(config) {
    const creds = credSchema.parse(config);
    await getToken(creds.client_id, creds.client_secret);
  },
  async upload(ctx: UploadContext) {
    const creds = credSchema.parse(ctx.config);
    return withTokenInvalidation(creds, async () => {
      const fileName = path.basename(ctx.filePath);
      const { signal } = ctx;
      const retry = <T>(fn: () => Promise<T>) => withRetry(fn, { signal });
      ctx.onProgress({ step: 'getToken' });
      const token = await retry(() => getCachedToken(creds.client_id, creds.client_secret, signal));
      const auth = `Bearer ${token}`;
      ctx.onProgress({ step: 'getAppId' });
      const appId = await retry(() => getAppId(token, ctx.apkInfo.applicationId, signal));
      const client = createHttpClient({ signal });
      ctx.onProgress({ step: 'getAppInfo' });
      const appInfo = await retry(async () => {
        const resp = await client.get(`${BASE_URL}/openapi/v1/publish/get-app-detail`, {
          headers: { Authorization: auth },
          params: { appId },
        });
        return checkHonorResult(resp.data, 'getAppInfo', resp.status);
      });
      const langInfo = appInfo.data?.languageInfo?.[0] ?? {};
      ctx.onProgress({ step: 'getUploadUrl' });
      const sha256 = await fileSha256(ctx.filePath);
      const uploadUrlData = await retry(async () => {
        const resp = await client.post(
          `${BASE_URL}/openapi/v1/publish/get-file-upload-url`,
          [{ fileName, fileType: 100, fileSize: ctx.apkInfo.size, fileSha256: sha256 }],
          {
            headers: { Authorization: auth },
            params: { appId },
            // 按原始文本接收并自行解析，保留 objectId 的 64 位精度
            responseType: 'text',
            transformResponse: [parseUploadUrlResponse],
          },
        );
        return checkHonorResult(resp.data, 'getUploadUrl', resp.status);
      });
      const uploadInfo = uploadUrlData.data?.[0];
      // 荣耀接口返回字段为 uploadUrl，兼容旧字段 url
      const uploadUrl: string | undefined = uploadInfo?.uploadUrl ?? uploadInfo?.url;
      if (!uploadUrl) {
        throw new ApkpubError({
          code: ErrorCode.CHANNEL_UPLOAD_FAILED,
          channel: 'honor',
          step: 'getUploadUrl',
          message: `获取上传地址失败: ${JSON.stringify(uploadUrlData)}`,
          retryable: false,
        });
      }
      ctx.onProgress({ step: 'uploading', percent: 0 });
      const uploadClient = createHttpClient({ timeout: UPLOAD_TIMEOUT_MS, signal });
      const form = new FormData();
      form.append('file', createReadStream(ctx.filePath), { filename: fileName });
      const uploadResp = await uploadClient.post(uploadUrl, form, {
        headers: { Authorization: auth, ...form.getHeaders() },
        maxBodyLength: Infinity,
        onUploadProgress: (e) => {
          if (e.total) ctx.onProgress({ step: 'uploading', percent: Math.round((e.loaded / e.total) * 100) });
        },
      });
      if (uploadResp.data?.code !== 0) {
        throw new ApkpubError({
          code: ErrorCode.CHANNEL_UPLOAD_FAILED,
          channel: 'honor',
          step: 'uploadFile',
          message: `上传文件失败 (HTTP ${uploadResp.status}): ${JSON.stringify(uploadResp.data)}`,
          retryable: true,
        });
      }
      ctx.onProgress({ step: 'bindApk' });
      const bindResp = await client.post(
        `${BASE_URL}/openapi/v1/publish/update-file-info`,
        buildBindFileBody(uploadInfo.objectId),
        { headers: { Authorization: auth, 'content-type': 'application/json' }, params: { appId } },
      );
      checkHonorResult(bindResp.data, 'bindApk', bindResp.status);
      ctx.onProgress({ step: 'updateDesc' });
      const descResp = await client.post(
        `${BASE_URL}/openapi/v1/publish/update-language-info`,
        {
          languageInfoList: [{
            appName: langInfo.appName,
            intro: langInfo.intro,
            // 荣耀接口的「新版本更新说明」字段名是 newFeature（对照 laiBao HonorVersionDesc.kt）
            newFeature: ctx.desc,
            briefIntro: langInfo.briefIntro,
            languageId: langInfo.languageId ?? 'zh-CN',
          }],
        },
        { headers: { Authorization: auth }, params: { appId } },
      );
      checkHonorResult(descResp.data, 'updateDesc', descResp.status);
      ctx.onProgress({ step: 'submit' });
      const submitResp = await submitOnce('honor', client, {
        method: 'POST', url: `${BASE_URL}/openapi/v1/publish/submit-audit`, data: { releaseType: 1 },
        headers: { Authorization: auth },
        params: { appId },
      }, 'code');
      checkHonorResult(submitResp.data, 'submit', submitResp.status);
      ctx.onProgress({ step: 'done', percent: 100 });
      return { message: '提交审核成功' };
    });
  },
};
