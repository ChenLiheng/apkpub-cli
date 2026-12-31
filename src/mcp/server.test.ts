import { describe, expect, it } from 'vitest';
import { buildDescriptor } from '../cli/descriptor.js';
import { buildMcpTools, createMcpJsonResponse, parsePublishRequest } from './server.js';

describe('MCP helpers', () => {
  it('暴露 apkpub_describe 工具', () => {
    const tools = buildMcpTools();
    expect(tools.map((tool) => tool.name)).toContain('apkpub_describe');
  });

  it('MCP JSON 响应保留 text JSON 并提供结构化结果', () => {
    const descriptor = buildDescriptor();
    const response = createMcpJsonResponse(descriptor);
    expect(JSON.parse(response.content[0]?.text ?? '{}')).toMatchObject({ name: 'apkpub-cli' });
    expect(response.structuredContent).toBe(descriptor);
  });
});

it('发布工具声明渠道数组非空且唯一', () => {
  const tool = buildMcpTools().find((item) => item.name === 'apkpub_publish');
  expect(tool?.inputSchema).toMatchObject({
    properties: { channels: { minItems: 1, uniqueItems: true, items: { minLength: 1 } } },
  });
});

describe('MCP 发布确认', () => {
  const args = { app: 'com.demo', apk: 'demo.apk' };
  it('拒绝未明确确认的正式发布和拼错的参数', () => {
    for (const extra of [{}, { confirmPublish: false }, { confirmPublish: 'true' }, { confirmPublish: true, dryrun: true }]) {
      expect(() => parsePublishRequest({ ...args, ...extra })).toThrow();
    }
    expect(parsePublishRequest({ ...args, confirmPublish: true }).dryRun).toBe(false);
  });
  it('预检工具强制 dryRun，兼容原有 dryRun 调用', () => {
    expect(parsePublishRequest({ ...args, confirmPublish: true, dryRun: false }, true).dryRun).toBe(true);
    expect(parsePublishRequest({ ...args, dryRun: true }).dryRun).toBe(true);
    expect(buildMcpTools().map((t) => t.name)).toEqual(expect.arrayContaining(['apkpub_history', 'apkpub_preflight']));
  });
});
