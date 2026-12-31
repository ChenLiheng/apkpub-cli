import { unknownSubmission } from '../submit.js';
import OSS from 'ali-oss';
import type { CustomChannelConfig } from '../../config/schema.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';
import { md5Sign } from '../../signers/md5.js';
import { resolveSecret } from '../../secrets/resolver.js';
import { assertSafeUrlAsync, createHttpClient, isRetryableError } from '../../utils/http.js';
import { prepareCustomUpload, type ValidOssConfig } from './prepare.js';
import type { UploadContext, UploadResult } from '../Channel.js';

interface StsToken {
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string;
  expiration: string;
}

/** 获取 STS 临时凭证 */
async function fetchStsToken(
  stsTokenUrl: string,
  signKey: string,
  contextB: string,
): Promise<StsToken> {
  await assertSafeUrlAsync(stsTokenUrl, 'STS Token URL', { allowHttp: true, warnOnHttp: true });
  const { value: resolvedSignKey } = await resolveSecret(signKey, { account: 'signKey' });
  const sign = md5Sign(contextB, resolvedSignKey);
  const client = createHttpClient();
  const response = await client.post(
    stsTokenUrl,
    new URLSearchParams({ c: JSON.stringify({ mode: 'text' }), b: contextB, sign }).toString(),
    { headers: { 'content-type': 'application/x-www-form-urlencoded' } },
  );
  if (response.status !== 200) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_AUTH_FAILED,
      message: `获取 STS Token 失败: HTTP ${response.status}`,
      retryable: response.status >= 500,
    });
  }
  const data = response.data?.data;
  if (!data?.AccessKeyId) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_AUTH_FAILED,
      message: 'STS Token 响应格式无效',
      retryable: false,
    });
  }
  return {
    accessKeyId: data.AccessKeyId,
    accessKeySecret: data.AccessKeySecret,
    securityToken: data.SecurityToken,
    expiration: data.Expiration,
  };
}

/** 创建 OSS 客户端 */
async function createOssClient(config: ValidOssConfig): Promise<OSS> {
  const { auth } = config;
  if (auth.mode === 'ak') {
    return new OSS({
      region: extractRegion(config.endpoint),
      accessKeyId: auth.accessKeyId,
      accessKeySecret: auth.accessKeySecret,
      bucket: config.bucket,
      endpoint: config.endpoint,
    });
  }

  const sts = await fetchStsToken(auth.stsTokenUrl, auth.signKey, auth.contextB);
  return new OSS({
    region: extractRegion(config.endpoint),
    accessKeyId: sts.accessKeyId,
    accessKeySecret: sts.accessKeySecret,
    stsToken: sts.securityToken,
    bucket: config.bucket,
    endpoint: config.endpoint,
    refreshSTSToken: async () => {
      const refreshed = await fetchStsToken(auth.stsTokenUrl, auth.signKey, auth.contextB);
      return {
        accessKeyId: refreshed.accessKeyId,
        accessKeySecret: refreshed.accessKeySecret,
        stsToken: refreshed.securityToken,
      };
    },
  });
}

function extractRegion(endpoint: string): string {
  const match = endpoint.match(/oss-([a-z0-9-]+)\./);
  return match?.[1] ?? 'cn-beijing';
}

/** OSS 上传 */
export async function uploadToOss(ctx: UploadContext, config: CustomChannelConfig): Promise<UploadResult> {
  const { ossConfig, objectKey, downloadUrl } = prepareCustomUpload(ctx, config);
  if (!ossConfig) throw new ApkpubError({ code: ErrorCode.CONFIG_INVALID, message: '需要 OSS 渠道配置' });
  ctx.onProgress({ step: 'connecting' });
  const client = await createOssClient(ossConfig);
  if (ctx.signal.aborted) {
    throw new ApkpubError({ code: ErrorCode.TIMEOUT, message: '操作已取消', retryable: false });
  }
  ctx.onProgress({ step: 'uploading', percent: 0 });

  // 取消信号触发时中止分片上传
  const onAbort = (): void => client.cancel();
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  try {
    await client.multipartUpload(objectKey, ctx.filePath, {
      progress: (p: number) => {
        ctx.onProgress({ step: 'uploading', percent: Math.round(p * 100) });
      },
    } as Parameters<typeof client.multipartUpload>[2]);
  } catch (err) {
    const failure = err as { status?: number; name?: string } | null;
    if (ctx.signal.aborted || isRetryableError(err) || failure?.name === 'RequestTimeoutError'
      || failure?.status === 408 || (failure?.status ?? 0) >= 500) {
      throw unknownSubmission(config.name, err);
    }
    throw err;
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
  }

  ctx.onProgress({ step: 'done', percent: 100 });
  return { downloadUrl, message: '上传成功' };
}
