import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { buildDescriptor } from '../cli/descriptor.js';
import { registerPublishCommand } from '../cli/publish.js';
import { buildMcpTools } from '../mcp/server.js';
import { resolveSkillSource } from './installer.js';

const root = resolveSkillSource();
if (!root) throw new Error('缺少随包发布的技能');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const main = read('SKILL.md');
const descriptor = buildDescriptor() as {
  commands: { name: string; options: { name: string }[] }[];
  channels: { name: string }[];
  publishStatuses: string[];
  errorCodes: string[];
  exitCodes: Record<string, string>;
};

describe('随包技能与运行时契约', () => {
  it('主文档链接全部参考页，页内相对链接可读取', () => {
    const files = readdirSync(path.join(root, 'references')).map((name) => 'references/' + name);
    for (const file of files) expect(main).toContain('](' + file + ')');
    for (const file of ['SKILL.md', ...files]) {
      for (const [, link] of read(file).matchAll(/\]\(([^)]+\.md)\)/g)) {
        expect(read(path.join(path.dirname(file), link)).trim()).not.toBe('');
      }
    }
  });

  it('实际发布选项与自描述一致，技能涵盖每个参数和结果状态', () => {
    const program = new Command();
    registerPublishCommand(program);
    const actual = program.commands[0].options.map((o) => o.long).sort();
    const publish = descriptor.commands.find((c) => c.name === 'publish');
    expect(publish?.options.map((o) => o.name).sort()).toEqual(actual);
    const docs = main + read('references/troubleshooting.md');
    const flags = new Set(docs.match(/--[a-z-]+/g));
    for (const flag of actual) expect(flags).toContain(flag);
    for (const status of descriptor.publishStatuses) expect(main).toContain('| `' + status + '` |');
  });

  it('参考表覆盖实际市场、错误码与退出码', () => {
    const channels = read('references/channels.md');
    const errors = read('references/troubleshooting.md');
    for (const { name } of descriptor.channels) expect(channels).toContain('`' + name + '`');
    for (const code of descriptor.errorCodes) expect(errors).toContain('`' + code + '`');
    for (const code of Object.keys(descriptor.exitCodes)) expect(errors).toContain('| ' + code + ' |');
  });

  it('MCP 表格与实际工具、参数及必填性一致', () => {
    const rows = [...read('references/mcp.md').matchAll(/^\| `(apkpub_\w+)` \| (.+?) \|$/gm)];
    const tools = buildMcpTools();
    expect(rows.map((row) => row[1]).sort()).toEqual(tools.map((tool) => tool.name).sort());
    for (const { name, inputSchema } of tools) {
      const { properties, required = [] } = inputSchema as { properties: object; required?: string[] };
      const params = rows.find((row) => row[1] === name)?.[2];
      const expected = Object.keys(properties).map((key) => required.includes(key) ? key : key + '?');
      expect(params === '无' ? [] : params?.split(', ').sort()).toEqual(expected.sort());
    }
  });
});
