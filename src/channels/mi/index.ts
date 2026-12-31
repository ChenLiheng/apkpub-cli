import { submitOnce } from '../submit.js';
import { z } from 'zod';
import { createReadStream } from 'node:fs';
import FormData from 'form-data';
import type { Channel, MarketInfo, UploadContext } from '../Channel.js';
import { MarketStateCache } from '../marketCache.js';
import { createHttpClient, ensureJsonObject, withRetry, QUERY_TIMEOUT_MS } from '../../utils/http.js';
import { fileMd5 } from '../../utils/files.js';
import { rsaEncrypt } from '../../signers/rsa.js';
import { md5Hex } from '../../signers/md5.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';

const DOMAIN = 'https://api.developer.xiaomi.com/devupload';
const QUERY_URL = `${DOMAIN}/dev/query`;
const PUSH_URL = `${DOMAIN}/dev/push`;

const credSchema = z.object({
  account: z.string().min(1),
  publicKey: z.string().min(1),
  privateKey: z.string().min(1),
});

// 小米应用信息响应（宽松解析：仅约束依赖字段，其余透传）
const packageInfoSchema = z
  .object({
    versionCode: z.coerce.number().optional(),
    versionName: z.coerce.string().optional(),
    appName: z.coerce.string().optional(),
  })
  .loose();

function buildSig(privateKey: string, hashes: { name: string; hash: string }[]): string {
  const sig = JSON.stringify({
    password: privateKey,
    sig: hashes.map((h) => ({ name: h.name, hash: h.hash })),
  });
  return sig;
}

// 小米 API 响应缓存（带 TTL），避免单次发布内重复查询触发频率限制
const queryCache = new MarketStateCache<{ state: MarketInfo; appName: string }>();

function resolveAppName(apkInfo: UploadContext['apkInfo']): string {
  const appName = queryCache.get(apkInfo.applicationId)?.appName || apkInfo.appName;
  if (!appName) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_STATE_FAILED,
      channel: 'mi',
      step: 'getAppInfo',
      message: '无法获取应用名：小米接口未返回 appName，且 APK 中未解析到应用名',
      retryable: false,
    });
  }
  return appName;
}

export const miChannel: Channel = {
  name: 'mi',
  label: '小米',
  type: 'market',
  fileNameIdentify: 'MI',
  credentialSchema: credSchema,
  async getMarketState(appId, config, options) {
    const cached = queryCache.get(appId);
    if (cached && !options?.refresh) return cached.state;
    const creds = credSchema.parse(config);
    const signal = options?.signal;
    // 只读查询，网络抖动时整体重试
    return withRetry(async () => {
      const requestData = JSON.stringify({ userName: creds.account, packageName: appId });
      const sigData = buildSig(creds.privateKey, [{ name: 'RequestData', hash: md5Hex(requestData) }]);
      const client = createHttpClient({ signal, timeout: QUERY_TIMEOUT_MS });
      const form = new URLSearchParams();
      form.set('RequestData', requestData);
      form.set('SIG', rsaEncrypt(sigData, creds.publicKey));
      const resp = await client.post(QUERY_URL, form.toString(), {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      const queryData = checkMiResult(resp.data, '获取App信息', resp.status);
      const info = packageInfoSchema.parse(queryData.packageInfo ?? queryData);
      const marketState = {
        reviewState: 'online' as const,
        enableSubmit: true,
        lastVersionCode: info.versionCode ?? 0,
        lastVersionName: info.versionName ?? '0',
      };
      const appName = info.appName ?? '';
      queryCache.set(appId, { state: marketState, appName });
      return marketState;
    }, { signal });
  },
  async validateCredentials(config) {
    credSchema.parse(config);
  },
  preflight({ apkInfo }) {
    resolveAppName(apkInfo);
  },
  async upload(ctx: UploadContext) {
    const creds = credSchema.parse(ctx.config);
    ctx.onProgress({ step: 'getAppInfo' });
    await miChannel.getMarketState!(ctx.apkInfo.applicationId, ctx.config, { signal: ctx.signal });
    const appName = resolveAppName(ctx.apkInfo);
    const requestData = JSON.stringify({
      userName: creds.account,
      synchroType: 1,
      appInfo: {
        appName,
        packageName: ctx.apkInfo.applicationId,
        updateDesc: ctx.desc,
      },
    });
    const apkHash = await fileMd5(ctx.filePath);
    const sigData = buildSig(creds.privateKey, [
      { name: 'RequestData', hash: md5Hex(requestData) },
      { name: 'apk', hash: apkHash },
    ]);
    ctx.onProgress({ step: 'uploading', percent: 0 });
    const form = new FormData();
    form.append('apk', createReadStream(ctx.filePath), { filename: 'app.apk' });
    form.append('RequestData', requestData);
    form.append('SIG', rsaEncrypt(sigData, creds.publicKey));
    const client = createHttpClient({ timeout: 600_000, signal: ctx.signal });
    const resp = await submitOnce('mi', client, {
      method: 'POST', url: PUSH_URL, data: form,
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
      onUploadProgress: (e) => {
        if (e.total) ctx.onProgress({ step: 'uploading', percent: Math.round((e.loaded / e.total) * 100) });
      },
    }, 'result');
    checkMiResult(resp.data, '上传Apk', resp.status);
    ctx.onProgress({ step: 'done', percent: 100 });
    return { message: '提交成功' };
  },
};

/** 校验小米业务返回码，返回已校验的响应对象 */
function checkMiResult(raw: unknown, action: string, status?: number): Record<string, any> {
  const data = ensureJsonObject(raw, { channel: 'mi', step: action, status });
  if (data.result !== 0) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_UPLOAD_FAILED,
      channel: 'mi',
      step: action,
      message: `${action}失败: ${data.message ?? '未知错误'}`,
      retryable: false,
    });
  }
  return data;
}
