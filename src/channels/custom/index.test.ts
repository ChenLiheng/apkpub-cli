import { describe, it, expect } from 'vitest';
import { createCustomChannel, mergeResolvedConfig } from './index.js';
import type { CustomChannelConfig } from '../../config/schema.js';

const config: CustomChannelConfig = {
  name: 'my-oss',
  type: 'custom',
  enable: true,
  uploadType: 'oss',
  endpoint: 'oss-cn-hangzhou.aliyuncs.com',
  bucket: 'b',
  objectKeyTemplate: '{fileName}',
  downloadUrlTemplate: 'https://cdn.example.com/{fileName}',
  auth: { mode: 'ak', accessKeyId: 'id', accessKeySecret: '${OSS_SECRET}' },
  headers: { Authorization: '${TOKEN}' },
  params: [],
};

describe('mergeResolvedConfig', () => {
  it('应使用上下文中已解析的 auth 与 headers', () => {
    const merged = mergeResolvedConfig(config, {
      auth: { mode: 'ak', accessKeyId: 'id', accessKeySecret: 'resolved' },
      headers: { Authorization: 'Bearer resolved' },
    });
    expect(merged.auth).toEqual({ mode: 'ak', accessKeyId: 'id', accessKeySecret: 'resolved' });
    expect(merged.headers).toEqual({ Authorization: 'Bearer resolved' });
    expect(merged.bucket).toBe('b');
  });

  it('上下文未提供时保留原始配置', () => {
    const merged = mergeResolvedConfig(config, {});
    expect(merged.auth).toEqual(config.auth);
    expect(merged.headers).toEqual(config.headers);
  });
});

it.each([
  { endpoint: undefined }, { bucket: '' }, { auth: undefined },
  { uploadType: 'http' as const, uploadUrl: ' ' },
])('体检拒绝缺少必填项的渠道 %o', async (overrides) => {
  const channel = createCustomChannel({ ...config, ...overrides });
  await expect(channel.validateCredentials!({})).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
});

it('OSS 下载模板错误时不进入上传阶段', async () => {
  const channel = createCustomChannel({ ...config, downloadUrlTemplate: '../{objectKey}' });
  const steps: string[] = [];
  await expect(channel.upload({
    apkInfo: { applicationId: 'app', versionCode: 1, versionName: '1', size: 1, filePath: 'app.apk' },
    filePath: 'app.apk', desc: '更新', signal: new AbortController().signal, config: {},
    onProgress: ({ step }) => steps.push(step),
  })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  expect(steps).not.toContain('uploading');
});
