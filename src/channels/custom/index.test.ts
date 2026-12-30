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

describe('自定义渠道模板预检', () => {
  const ctx = {
    apkInfo: { applicationId: 'com.demo', versionCode: 2, versionName: '1.1', size: 1, filePath: 'demo.apk' },
    filePath: 'demo.apk', config: {},
  };

  it.each(['', '   ', 'ftp://example.com/app.apk', 'https://', 'https:/app.apk',
    'https://bad host/app.apk', 'https://example.com/{fileNmae}', '{constructor}', '{bad-key}', '{fileName', '{{fileName}}'])(
    '体检和实际预检拒绝下载模板 %j', async (downloadUrlTemplate) => {
      const channel = createCustomChannel({ ...config, downloadUrlTemplate });
      await expect(channel.validateCredentials!({})).rejects.toThrow();
      expect(() => channel.preflight!(ctx)).toThrow();
    },
  );

  it.each(['{objectKey}', 'builds/{fileName}', 'http://cdn.example.com/{objectKey}',
    'https://cdn.example.com/{appId}/{versionCode}?v={versionName}'])(
    '保留相对路径和合法下载地址 %s', async (downloadUrlTemplate) => {
      const channel = createCustomChannel({ ...config, downloadUrlTemplate });
      await expect(channel.validateCredentials!({})).resolves.toBeUndefined();
      expect(() => channel.preflight!(ctx)).not.toThrow();
    },
  );

  it.each([
    { objectKeyTemplate: '{fileNmae}' }, { objectKeyTemplate: '{objectKey}' },
    { uploadType: 'http' as const, uploadUrl: 'https://example.com/{badKey}' },
  ])('拒绝对象路径或上传地址中不可用的占位符 %o', (overrides) => {
    expect(() => createCustomChannel({ ...config, ...overrides }).preflight!(ctx)).toThrow(/占位符/);
  });

  it.each(['', '   '])('体检和发布预检拒绝空白 OSS 对象名 %j', async (objectKeyTemplate) => {
    const channel = createCustomChannel({
      ...config, objectKeyTemplate, downloadUrlTemplate: 'https://example.com/app.apk',
    });
    await expect(channel.validateCredentials!({})).rejects.toThrow(/OSS 对象名称不能为空/);
    expect(() => channel.preflight!(ctx)).toThrow(/OSS 对象名称不能为空/);
  });

  it('按实际 APK 渲染后再次检查 OSS 对象名称', () => {
    const channel = createCustomChannel({ ...config, objectKeyTemplate: '{versionName}' });
    expect(() => channel.preflight!({ ...ctx, apkInfo: { ...ctx.apkInfo, versionName: ' ' } }))
      .toThrow(/OSS 对象名称不能为空/);
  });

  it('HTTP 直传允许不使用对象名称', async () => {
    const channel = createCustomChannel({
      ...config, uploadType: 'http', objectKeyTemplate: '', uploadUrl: 'https://example.com/upload',
    });
    await expect(channel.validateCredentials!({})).resolves.toBeUndefined();
    expect(() => channel.preflight!(ctx)).not.toThrow();
  });

  it('使用解析后的 OSS 凭证检查空白密钥', async () => {
    const channel = createCustomChannel(config);
    const resolved = { auth: { mode: 'ak', accessKeyId: 'id', accessKeySecret: ' ' } };
    await expect(channel.validateCredentials!(resolved)).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(() => channel.preflight!({ ...ctx, config: resolved })).toThrow(/访问密钥/);
  });
});
