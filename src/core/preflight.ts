import { retryTargets } from './history.js';
import type { AppConfig } from '../config/schema.js';
import type { Channel } from '../channels/Channel.js';
import { resolveChannels } from '../channels/registry.js';
import { ApkpubError, ErrorCode } from '../errors/ApkpubError.js';

/** 发布前的输入校验结果 */
export interface PublishInputs {
  channels: Channel[];
  updateDesc: string;
}

/**
 * 校验发布输入：更新描述不能为空、至少有一个可用渠道。
 * CLI 与 MCP 共用，保证两个入口的校验规则一致。
 */
export function preparePublishInputs(
  appConfig: AppConfig,
  options: { channels?: string[]; desc?: string },
): PublishInputs {
  const updateDesc = (options.desc ?? appConfig.extension.updateDesc ?? '').trim();
  if (!updateDesc) {
    throw new ApkpubError({
      code: ErrorCode.INVALID_ARGUMENT,
      message: '请提供更新描述（CLI 用 --desc，MCP 用 desc 参数），或在配置 extension.updateDesc 中设置默认值',
      retryable: false,
    });
  }
  const names = options.channels;
  if (names && (!names.length || names.some((name) => !name.trim()) || new Set(names).size !== names.length)) {
    throw new ApkpubError({
      code: ErrorCode.INVALID_ARGUMENT,
      message: '发布渠道列表不能为空，渠道名称不能为空或重复',
      retryable: false,
    });
  }
  const channels = resolveChannels(appConfig, options.channels);
  if (channels.length === 0) {
    throw new ApkpubError({
      code: ErrorCode.CHANNEL_NOT_FOUND,
      message: '没有可用的发布渠道',
      retryable: false,
    });
  }
  return { channels, updateDesc };
}

/** CLI 与 MCP 在确认发布前解析实际重试范围，空集合不会回退到全部渠道 */
export async function resolvePublishInputs(
  appConfig: AppConfig,
  options: { channels?: string[]; desc?: string; retryFailed?: string },
): Promise<PublishInputs> {
  if (options.retryFailed === undefined) return preparePublishInputs(appConfig, options);
  const targets = await retryTargets(appConfig.applicationId, options.retryFailed, options.channels);
  return preparePublishInputs(appConfig, { ...options, channels: targets.map((entry) => entry.name) });
}
