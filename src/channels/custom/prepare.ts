import path from 'node:path';
import type { CustomChannelConfig } from '../../config/schema.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';
import { assertSafeUrl } from '../../utils/http.js';
import { renderTemplate } from '../../utils/template.js';
import type { UploadContext } from '../Channel.js';

function invalid(message: string): never {
  throw new ApkpubError({ code: ErrorCode.CONFIG_INVALID, message, retryable: false });
}

/** 仅检查已解析的配置，不请求凭证或上传文件 */
export function checkCustomConfig(config: CustomChannelConfig): void {
  if (config.uploadType === 'http') {
    if (!config.uploadUrl?.trim()) invalid('HTTP 渠道需要配置 uploadUrl');
    assertSafeUrl(config.uploadUrl.replace(/\{\w+\}/g, '1'), '上传地址', { allowHttp: true });
    return;
  }
  const { endpoint, bucket, auth } = config;
  if (!endpoint?.trim() || !bucket?.trim()) invalid('OSS 渠道需要配置 endpoint 和 bucket');
  assertSafeUrl(endpoint.startsWith('http') ? endpoint : `https://${endpoint}`, 'OSS endpoint');
  if (!auth) invalid('OSS 渠道需要配置 auth');
  if (auth.mode === 'ak') {
    if (!auth.accessKeyId.trim() || !auth.accessKeySecret.trim()) invalid('OSS 访问密钥不能为空');
  } else {
    if (!auth.signKey.trim()) invalid('STS 签名密钥不能为空');
    assertSafeUrl(auth.stsTokenUrl, 'STS Token URL', { allowHttp: true });
  }
}

/** 在发起请求前渲染全部模板，避免上传成功后因下载地址错误而误报失败 */
export function prepareCustomUpload(
  { apkInfo, filePath }: Pick<UploadContext, 'apkInfo' | 'filePath'>,
  config: CustomChannelConfig,
) {
  checkCustomConfig(config);
  const fileName = path.basename(filePath);
  const values = {
    appId: apkInfo.applicationId,
    versionName: apkInfo.versionName,
    versionCode: apkInfo.versionCode,
    fileName,
  };
  const objectKey = renderTemplate(config.objectKeyTemplate, values);
  const context = { ...values, objectKey };
  const downloadUrl = renderTemplate(config.downloadUrlTemplate, context);
  const uploadUrl = config.uploadType === 'http' ? renderTemplate(config.uploadUrl!, context) : '';
  if (config.uploadType === 'http') assertSafeUrl(uploadUrl, '上传地址', { allowHttp: true });
  return { fileName, objectKey, uploadUrl, downloadUrl };
}
