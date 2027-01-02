import { getChannelMetas } from '../channels/registry.js';
import { ExitCode } from '../core/result.js';
import { ErrorCode } from '../errors/ApkpubError.js';
import { PACKAGE_VERSION } from '../version.js';

const COMMANDS = [
  {
    name: 'init',
    description: '创建应用配置',
    options: [
      { name: '--name', required: false, description: '应用显示名称' },
      { name: '--app', required: false, description: '应用包名' },
      { name: '--apk', required: false, description: '从 APK 自动读取应用包名' },
      { name: '--channels', required: false, description: '启用的市场渠道' },
      { name: '--json', required: false, description: 'JSON 输出' },
    ],
  },
  {
    name: 'channels',
    description: '列出内置市场及凭证字段',
    options: [{ name: '--json', required: false, description: 'JSON 输出' }],
  },
  {
    name: 'config',
    description: 'list 列出应用，get <appId> 查看脱敏配置，set <appId> 修改渠道。ui / export / import 参见子命令帮助',
    options: [
      { name: '--channel', required: false, description: 'set 必填，目标渠道名' },
      { name: '--enable', required: false, description: 'set 启用或禁用渠道（true/false）' },
      { name: '--param', required: false, description: 'set 设置 key=value，可重复传入' },
      { name: '--json', required: false, description: 'list / get / set 支持 JSON 输出' },
    ],
  },
  {
    name: 'publish',
    description: '发布 APK 到指定渠道',
    options: [
      { name: '--app', required: true, description: '应用包名' },
      { name: '--apk', required: true, description: 'APK 文件或目录' },
      { name: '--channels', required: false, description: '省略时发布到全部启用渠道，指定时名称不能为空或重复' },
      { name: '--desc', required: false, description: '更新描述；配置中未设置 extension.updateDesc 时必填（dry-run 同样）' },
      { name: '--parallel', required: false, description: '默认 1，仅传开关时全部并行' },
      { name: '--strict-preflight', required: false, description: '正式发布前集中复核所有目标，通过后才上传，不回滚远端结果' },
      { name: '--retry-failed', required: false, description: '指定原任务 ID，仅重试明确失败的渠道' },
      { name: '--dry-run', required: false, description: '仅预检' },
      { name: '--yes', required: false, description: '跳过交互确认（仅终端交互模式下会提示确认）' },
      { name: '--json', required: false, description: 'JSON 输出' },
      { name: '--no-progress', required: false, description: '禁用进度显示' },
      { name: '--debug', required: false, description: '调试模式：在 stderr 输出调试日志' },
    ],
  },
  {
    name: 'history',
    description: '按时间倒序查看本机正式发布任务',
    options: [
      { name: '--app', required: false, description: '按包名筛选' },
      { name: '--id', required: false, description: '任务 ID' },
      { name: '--limit', required: false, description: '条数 1 至 100，默认 20' },
      { name: '--json', required: false, description: 'JSON 输出' },
    ],
  },
  {
    name: 'status',
    description: '查询市场审核状态',
    options: [
      { name: '--app', required: true, description: '应用包名' },
      { name: '--channels', required: false, description: '渠道列表' },
      { name: '--json', required: false, description: 'JSON 输出' },
    ],
  },
  {
    name: 'info',
    description: '解析 APK 信息',
    options: [
      { name: '<apk>', required: true, description: 'APK 文件路径' },
      { name: '--json', required: false, description: 'JSON 输出' },
    ],
  },
  {
    name: 'doctor',
    description: '配置与凭证体检',
    options: [
      { name: '--app', required: true, description: '应用包名' },
      { name: '--json', required: false, description: 'JSON 输出' },
    ],
  },
  {
    name: 'mcp',
    description: '启动 MCP server 模式',
    options: [],
  },
  {
    name: 'skill',
    description: '管理随包发布的 Agent skill：install [--force] [--all] / status / uninstall [--force]',
    options: [
      { name: '--force', required: false, description: 'install：覆盖被修改过的文件（先备份）；uninstall：同时删除被修改过的文件' },
      { name: '--all', required: false, description: 'install：为所有支持的 Agent 安装，即使未检测到' },
      { name: '--json', required: false, description: 'JSON 输出' },
    ],
  },
];

const AGENT_WORKFLOW = [
  'apkpub_describe 或 apkpub describe --json。查询类任务只执行所需操作',
  'apkpub_info 或 apkpub info <apk> --json。目录模式逐个检查匹配文件',
  'apkpub config get <id> --json 核对目标和默认描述。缺少配置时按需非交互初始化，再用 apkpub_doctor 或 apkpub doctor --app <id> --json 体检',
  '按需用 apkpub_status 或 apkpub status --app <id> --channels <渠道> --json 查询审核状态',
  '中断或重试先用 apkpub_history 或 apkpub history --app <id> --json 核实正式任务，按 retryPolicy 缩小范围',
  'apkpub_preflight 或 apkpub publish --app <id> --apk <path> --channels <渠道> --desc <描述> --dry-run --json。所有目标应为 dry_run，仅预检时到此停止',
  '向用户展示包名、版本、文件、渠道与更新描述，取得正式发布的明确同意。输入变化后重新预检并确认',
  '保持预检参数，多渠道建议 apkpub_publish confirmPublish=true strictPreflight=true 或 apkpub publish --app <id> --apk <path> --channels <渠道> --desc <描述> --strict-preflight --json --yes --no-progress',
  '检查顶层错误、ok、dryRun 和逐渠道 results，汇报 publishId 和后续操作。提交成功不代表已上线',
];

function defaultEnvName(channel: string, field: string): string {
  return `${channel.toUpperCase()}_${field.toUpperCase()}`;
}

/** 构建 Agent/CLI 共享能力描述 */
export function buildDescriptor(): Record<string, unknown> {
  const channels = getChannelMetas().map((channel) => ({
    ...channel,
    credentialFields: channel.credentialFields.map((field) => ({
      ...field,
      env: field.name === 'fileNameIdentify' ? undefined : defaultEnvName(channel.name, field.name),
    })),
  }));

  return {
    name: 'apkpub-cli',
    version: PACKAGE_VERSION,
    commands: COMMANDS,
    channels,
    agentWorkflow: AGENT_WORKFLOW,
    publishStatuses: ['success', 'failed', 'unknown', 'skipped', 'dry_run'],
    retryPolicy: 'history 核对 completed 和逐渠道状态。unknown、未完成或 PUBLISH_LOCKED 先核实，禁止直接重发。严格预检阻断且未上传时修复后重新预检原目标。--retry-failed 或 retryFailed 只选明确失败且未占用的渠道，沿用原 APK、重新预检和确认。重试失败时 attempted=true 用新 ID，未进入上传仍用原 ID。',
    exitCodes: {
      [ExitCode.SUCCESS]: '命令成功，预检和跳过不代表已上传',
      [ExitCode.INTERNAL]: '内部错误',
      [ExitCode.INVALID_ARGUMENT]: '参数/配置/密钥错误',
      [ExitCode.VERSION_CHECK_FAILED]: '全部渠道均因版本号过低失败',
      [ExitCode.PARTIAL_FAILURE]: '发布部分成功且有失败或未知，或部分查询失败、skill 安装出错',
      [ExitCode.ALL_FAILED]: '发布无成功且有失败或未知（退出码 3 除外），或市场查询全失败、doctor 存在未通过渠道',
      [ExitCode.CANCELLED]: '用户取消（publish 确认提示选择否，或再次 Ctrl+C 强制退出）',
    },
    errorCodes: Object.values(ErrorCode),
    jsonSchema: {
      history: {
        ok: 'boolean',
        records: [{
          publishId: 'string', retryOf: 'string?', appId: 'string', startedAt: 'string',
          durationMs: 'number', completed: 'boolean',
          results: [{
            name: 'string', status: 'string', skipReason: 'string?', versionCode: 'number?', sha256: 'string?',
            code: 'string?', retryable: 'boolean?', attempted: 'boolean?',
          }],
        }],
      },
      publishResult: {
        ok: 'boolean',
        publishId: 'string', retryOf: 'string?', startedAt: 'string', durationMs: 'number',
        dryRun: 'boolean',
        results: [{ name: 'string', label: 'string', status: 'string', retryable: 'boolean?', skipReason: 'string?', downloadUrl: 'string?', error: 'object?' }],
        summary: { total: 'number', success: 'number', failed: 'number', skipped: 'number', unknown: 'number?' },
      },
    },
  };
}
