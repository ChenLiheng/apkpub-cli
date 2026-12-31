import { describe, expect, it, vi } from 'vitest';
import { uploadToOss } from './oss.js';
import type { CustomChannelConfig } from '../../config/schema.js';

const { connect, multipartUpload } = vi.hoisted(() => ({
  connect: vi.fn(),
  multipartUpload: vi.fn(),
}));

vi.mock('ali-oss', () => ({
  default: class {
    multipartUpload = multipartUpload;
    constructor(options: unknown) {
      connect(options);
    }
  },
}));

const config: CustomChannelConfig = {
  name: 'cdn', type: 'custom', enable: true, params: [], uploadType: 'oss',
  endpoint: 'oss-cn-hangzhou.aliyuncs.com', bucket: 'demo',
  auth: { mode: 'ak', accessKeyId: 'test-id', accessKeySecret: 'test-secret' },
  objectKeyTemplate: 'apps/{versionCode}/{fileName}', downloadUrlTemplate: '{objectKey}',
};

const ctx = {
  apkInfo: { applicationId: 'com.demo', versionCode: 2, versionName: '1.1', size: 1, filePath: 'demo.apk' },
  filePath: 'demo.apk', config: {}, desc: '更新', signal: new AbortController().signal, onProgress: vi.fn(),
};

describe('OSS 上传', () => {
  it('校验成功后传递凭证和对象路径，返回相对下载地址', async () => {
    const result = await uploadToOss(ctx, config);
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({
      region: 'cn-hangzhou', bucket: 'demo', accessKeyId: 'test-id', accessKeySecret: 'test-secret',
    }));
    expect(multipartUpload).toHaveBeenCalledWith('apps/2/demo.apk', 'demo.apk', expect.any(Object));
    expect(result.downloadUrl).toBe('apps/2/demo.apk');
  });

  it.each([{ bucket: ' ' }, { downloadUrlTemplate: '' }, { downloadUrlTemplate: '{fileNmae}' }])(
    '配置无效时不创建客户端 %o', async (overrides) => {
      connect.mockClear();
      await expect(uploadToOss(ctx, { ...config, ...overrides })).rejects.toThrow();
      expect(connect).not.toHaveBeenCalled();
    },
  );
});

it('分片上传连接断开时不假定远端失败', async () => {
  multipartUpload.mockRejectedValueOnce(Object.assign(new Error('断连'), { code: 'ECONNRESET' }));
  await expect(uploadToOss(ctx, config)).rejects.toMatchObject({ code: 'SUBMIT_RESULT_UNKNOWN', retryable: false });
});
