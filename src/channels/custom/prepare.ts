import path from 'node:path';
import type { CustomChannelConfig } from '../../config/schema.js';
import { ApkpubError, ErrorCode } from '../../errors/ApkpubError.js';
import { assertSafeUrl } from '../../utils/http.js';
import { renderTemplate, type TemplateContext } from '../../utils/template.js';
import type { UploadContext } from '../Channel.js';

export type ValidOssConfig = CustomChannelConfig & {
  uploadType: 'oss';
  endpoint: string;
  bucket: string;
  auth: NonNullable<CustomChannelConfig['auth']>;
};

function invalid(message: string): never {
  throw new ApkpubError({ code: ErrorCode.CONFIG_INVALID, message, retryable: false });
}

function validateOssConfig(config: CustomChannelConfig): asserts config is ValidOssConfig {
  const { endpoint, bucket, auth } = config;
  if (config.uploadType !== 'oss') invalid('需要 OSS 渠道配置');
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

/** 下载地址仅用于返回给调用方，允许相对路径，不请求远端 */
function validateDownloadUrl(value: string): void {
  const address = value.trim();
  if (!address) invalid('下载地址不能为空');
  if (/^[^/?#]*:/.test(address)) {
    if (!/^https?:\/\/[^/\s]/i.test(address) || !URL.canParse(address)) {
      invalid('下载地址必须是有效的 HTTP/HTTPS 地址或相对路径');
    }
  } else if (/^[/?#]/.test(address)) {
    invalid('下载地址缺少有效的相对路径');
  }
}

/** 体检使用示例值，发布预检和上传使用实际 APK 信息 */
export function checkCustomConfig(
  config: CustomChannelConfig,
  values: TemplateContext = {
    appId: 'com.example.app', versionName: '1.0', versionCode: 1, fileName: 'app.apk',
  },
) {
  const objectKey = renderTemplate(config.objectKeyTemplate, values);
  if (config.uploadType === 'oss' && !objectKey.trim()) invalid('OSS 对象名称不能为空');
  const context = { ...values, objectKey };
  const downloadUrl = renderTemplate(config.downloadUrlTemplate, context);
  validateDownloadUrl(downloadUrl);
  if (config.uploadType === 'http') {
    if (!config.uploadUrl?.trim()) invalid('HTTP 渠道需要配置 uploadUrl');
    const uploadUrl = renderTemplate(config.uploadUrl, context);
    assertSafeUrl(uploadUrl, '上传地址', { allowHttp: true });
    return { fileName: values.fileName, uploadUrl, downloadUrl };
  }
  validateOssConfig(config);
  return { ossConfig: config, objectKey, downloadUrl };
}

/** 在发起请求前渲染全部模板，避免上传成功后因下载地址错误而误报失败 */
export function prepareCustomUpload(
  { apkInfo, filePath }: Pick<UploadContext, 'apkInfo' | 'filePath'>,
  config: CustomChannelConfig,
) {
  return checkCustomConfig(config, {
    appId: apkInfo.applicationId,
    versionName: apkInfo.versionName,
    versionCode: apkInfo.versionCode,
    fileName: path.basename(filePath),
  });
}
