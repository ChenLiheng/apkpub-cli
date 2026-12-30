import { describe, it, expect } from 'vitest';
import type { AppConfig } from '../config/schema.js';
import { ErrorCode } from '../errors/ApkpubError.js';
import { preparePublishInputs } from './preflight.js';

function makeAppConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    schemaVersion: 1,
    name: '示例',
    applicationId: 'com.example.app',
    createTime: 0,
    enableChannel: false,
    channels: [{ name: 'huawei', type: 'market', enable: true, params: [] }],
    extension: {},
    ...overrides,
  } as AppConfig;
}

describe('preparePublishInputs', () => {
  it('更新描述为空时抛 INVALID_ARGUMENT', () => {
    expect(() => preparePublishInputs(makeAppConfig(), { desc: '   ' })).toThrow(
      expect.objectContaining({ code: ErrorCode.INVALID_ARGUMENT }),
    );
  });

  it('未传描述时回退到配置中的默认描述并去除首尾空白', () => {
    const inputs = preparePublishInputs(makeAppConfig({ extension: { updateDesc: '  默认描述 ' } }), {});
    expect(inputs.updateDesc).toBe('默认描述');
    expect(inputs.channels.map((c) => c.name)).toEqual(['huawei']);
  });

  it('没有启用的渠道时抛 CHANNEL_NOT_FOUND', () => {
    const appConfig = makeAppConfig({
      channels: [{ name: 'huawei', type: 'market', enable: false, params: [] }],
    });
    expect(() => preparePublishInputs(appConfig, { desc: '更新' })).toThrow(
      expect.objectContaining({ code: ErrorCode.CHANNEL_NOT_FOUND }),
    );
  });
});

describe('发布目标校验', () => {
  it.each([[], [''], ['  '], ['huawei', 'huawei']].map((channels) => ({ channels })))(
    '拒绝无效列表 $channels', ({ channels }) => {
      expect(() => preparePublishInputs(makeAppConfig(), { channels, desc: '更新' }))
        .toThrow(expect.objectContaining({ code: ErrorCode.INVALID_ARGUMENT }));
    },
  );

  it('全量发布拒绝未知市场，指定有效渠道仍可发布', () => {
    const config = makeAppConfig();
    config.channels.push({ name: 'unknown', type: 'market', enable: true, params: [] });
    expect(() => preparePublishInputs(config, { desc: '更新' })).toThrow(/unknown/);
    expect(preparePublishInputs(config, { channels: ['huawei'], desc: '更新' }).channels).toHaveLength(1);
    config.channels[1].enable = false;
    expect(preparePublishInputs(config, { desc: '更新' }).channels).toHaveLength(1);
  });
});
