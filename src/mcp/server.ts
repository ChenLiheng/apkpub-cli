import { listHistory } from '../core/history.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { parseApk } from '../apk/ApkParser.js';
import { loadConfig } from '../config/store.js';
import { Dispatcher } from '../core/Dispatcher.js';
import { queryMarketStatus, runDoctor } from '../core/inspect.js';
import { resolvePublishInputs } from '../core/preflight.js';
import { ApkpubError, ErrorCode, toApkpubError } from '../errors/ApkpubError.js';
import { buildDescriptor } from '../cli/descriptor.js';
import { PACKAGE_VERSION } from '../version.js';

const infoSchema = z.object({ apk: z.string().min(1) });
const statusSchema = z.object({ app: z.string().min(1), channels: z.array(z.string()).optional() });
const historySchema = z.strictObject({
  app: z.string().min(1).optional(), id: z.uuid().optional(), limit: z.number().int().min(1).max(100).optional(),
});
const publishSchema = z.strictObject({
  strictPreflight: z.boolean().optional(),
  confirmPublish: z.boolean().optional(),
  retryFailed: z.uuid().optional(),
  app: z.string().min(1),
  apk: z.string().min(1),
  channels: z.array(z.string()).optional(),
  desc: z.string().optional(),
  dryRun: z.boolean().optional(),
  parallel: z.number().int().positive().optional(),
});
const doctorSchema = z.object({ app: z.string().min(1) });

export function parsePublishRequest(params: unknown, preflight = false) {
  const parsed = publishSchema.safeParse(params);
  if (!parsed.success) throw new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: '发布参数无效，请检查工具参数定义' });
  const input = parsed.data;
  if (!preflight && !input.dryRun && input.confirmPublish !== true) {
    throw new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: '正式发布必须先取得用户确认并传入 confirmPublish: true' });
  }
  return { ...input, dryRun: preflight || input.dryRun === true };
}

export function createMcpJsonResponse(data: unknown): {
  content: { type: 'text'; text: string }[];
  structuredContent: unknown;
} {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function buildMcpTools(): {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}[] {
  const publishProperties = {
    app: { type: 'string', description: '应用包名' },
    apk: { type: 'string', description: 'APK 文件或目录路径' },
    channels: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } },
    desc: { type: 'string', description: '更新描述' },
    retryFailed: { type: 'string', format: 'uuid', description: '仅重试原任务明确失败的渠道' },
    parallel: { type: 'integer', minimum: 1 },
  };
  return [
    {
      name: 'apkpub_describe',
      description: '输出 apkpub 命令、渠道、退出码与 Agent 推荐工作流',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'apkpub_info',
      description: '解析 APK 文件，获取包名、版本号等信息',
      inputSchema: {
        type: 'object',
        properties: { apk: { type: 'string', description: 'APK 文件路径' } },
        required: ['apk'],
      },
    },
    {
      name: 'apkpub_status',
      description: '查询应用在各市场的审核状态与线上版本',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string', description: '应用包名' },
          channels: { type: 'array', items: { type: 'string' }, description: '渠道列表' },
        },
        required: ['app'],
      },
    },
    {
      name: 'apkpub_history',
      description: '查看本机正式发布记录',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: { app: { type: 'string' }, id: { type: 'string', format: 'uuid' }, limit: { type: 'integer', minimum: 1, maximum: 100 } },
      },
    },
    {
      name: 'apkpub_preflight',
      description: '预检 APK 与目标渠道，不上传',
      inputSchema: { type: 'object', properties: publishProperties, required: ['app', 'apk'], additionalProperties: false },
    },
    {
      name: 'apkpub_publish',
      description: '正式发布前须经用户确认并传 confirmPublish=true。dryRun=true 仅预检',
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          ...publishProperties,
          dryRun: { type: 'boolean' },
          strictPreflight: { type: 'boolean', description: '全部渠道预检通过才开始上传' },
          confirmPublish: { type: 'boolean', description: '用户已明确确认本次正式发布' },
        },
        required: ['app', 'apk'],
      },
    },
    {
      name: 'apkpub_doctor',
      description: '体检应用配置与各渠道凭证',
      inputSchema: {
        type: 'object',
        properties: { app: { type: 'string', description: '应用包名' } },
        required: ['app'],
      },
    },
  ];
}

/** 启动 MCP Server */
export async function startMcpServer(): Promise<void> {
  const server = new Server(
    { name: 'apkpub-cli', version: PACKAGE_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: buildMcpTools() }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    const params = (args ?? {}) as Record<string, unknown>;

    try {
      switch (name) {
        case 'apkpub_describe': {
          const descriptor = buildDescriptor();
          return createMcpJsonResponse(descriptor);
        }
        case 'apkpub_info': {
          const { apk } = infoSchema.parse(params);
          const info = await parseApk(apk);
          return createMcpJsonResponse(info);
        }
        case 'apkpub_status': {
          const { app, channels: channelNames } = statusSchema.parse(params);
          const appConfig = await loadConfig(app);
          // 单渠道查询失败只记录在该渠道结果中，不影响其他渠道
          const results = (await queryMarketStatus(appConfig, channelNames)).map((r) =>
            r.unsupported
              ? { channel: r.name, state: 'n/a' }
              : r.ok
                ? { channel: r.name, ...r.state }
                : { channel: r.name, error: r.error?.message, code: r.error?.code },
          );
          const output = { ok: results.every((r) => !('error' in r)), results };
          return createMcpJsonResponse(output);
        }
        case 'apkpub_history':
          return createMcpJsonResponse({ ok: true, records: await listHistory(historySchema.parse(params)) });
        case 'apkpub_preflight':
        case 'apkpub_publish': {
          const input = parsePublishRequest(params, name === 'apkpub_preflight');
          const appConfig = await loadConfig(input.app);
          const { channels, updateDesc } = await resolvePublishInputs(appConfig, input);
          const result = await new Dispatcher().dispatch({
            appConfig, channels, apkPath: input.apk, updateDesc, dryRun: input.dryRun,
            strictPreflight: input.strictPreflight, retryOf: input.retryFailed, parallel: input.parallel,
            signal: extra.signal,
          });
          return createMcpJsonResponse(result);
        }
        case 'apkpub_doctor': {
          const { app } = doctorSchema.parse(params);
          const appConfig = await loadConfig(app);
          const checks = (await runDoctor(appConfig)).map((r) =>
            r.ok ? { channel: r.name, ok: true } : { channel: r.name, ok: false, error: r.error?.message },
          );
          const output = { ok: checks.every((c) => c.ok), checks };
          return createMcpJsonResponse(output);
        }
        default:
          return { content: [{ type: 'text', text: JSON.stringify({ error: `未知工具: ${name}` }) }], isError: true };
      }
    } catch (err) {
      const apkErr = err instanceof z.ZodError
        ? new ApkpubError({ code: ErrorCode.INVALID_ARGUMENT, message: '工具参数无效' })
        : toApkpubError(err);
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: apkErr.message, code: apkErr.code }) }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
