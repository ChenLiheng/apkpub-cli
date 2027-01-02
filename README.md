# apkpub-cli

[![npm version](https://img.shields.io/npm/v/apkpub-cli.svg)](https://www.npmjs.com/package/apkpub-cli)
[![npm downloads](https://img.shields.io/npm/dm/apkpub-cli.svg)](https://www.npmjs.com/package/apkpub-cli)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

一条命令，将已签名的 APK 发布到华为、小米、OPPO、VIVO、荣耀、应用宝，也可上传到阿里云 OSS 或自定义 HTTP 服务。

[官网与在线体验](https://chenliheng.github.io/apkpub-cli/) · [快速开始](#快速开始) · [命令速查](#命令速查) · [市场渠道](#内置市场渠道) · [配置管理](#配置管理) · [发布参数](#发布参数) · [失败恢复](#失败恢复) · [自定义渠道](#自定义渠道) · [AI Agent](#ai-agent) · [CI 集成](#ci-集成) · [常见问题](#常见问题)

- **选包与分发**　多个市场共用一个 APK，或从目录中为每个渠道匹配独立包。支持串行和并行上传。
- **发布保护**　上传前核对包名、线上版本和审核状态。可要求所有目标通过预检后才开始上传。
- **失败恢复**　按任务查询本机发布历史，单独重试明确失败的渠道，区分提交成功、失败和结果未知。
- **本地与自动化**　支持配置向导、浏览器编辑、CI 的 JSON 输出，以及 Agent Skill 和 MCP 工具。

## 安装

需要 Node.js 20 或更高版本。任选一种方式全局安装。

```bash
npm install -g apkpub-cli
# 或
pnpm add -g apkpub-cli
```

运行 `apkpub --version` 检查安装，`apkpub --help` 查看命令。

## 快速开始

以下示例在本地终端把同一个 APK 提交到华为和小米。请准备已签名的 APK 和两个市场的 API 凭证，将示例路径、包名和更新说明替换为实际值。

### 1. 确认包名和版本

```bash
apkpub info ./app-release.apk
```

核对 `applicationId`、`versionName` 和 `versionCode`。下文假设包名为 `com.example.app`。

### 2. 初始化并检查凭证

首次使用时运行 `apkpub init`，按提示填写应用名称和包名，选择华为、小米并配置凭证。已有配置可直接体检。

```bash
apkpub doctor --app com.example.app
apkpub status --app com.example.app --channels huawei,mi
```

`doctor` 检查全部启用渠道。`status` 查询所选市场的审核状态及可用的线上版本号。需要修改配置时可打开 [本地编辑页](#可视化配置)。

### 3. 预检，不上传

```bash
apkpub publish --app com.example.app --apk ./app-release.apk \
  --channels huawei,mi --desc "修复启动闪退" --dry-run
```

确认两个渠道都返回 `dry_run`。预检会访问支持状态查询的市场，但不会上传 APK，也不会写入正式发布历史或审计。

### 4. 确认并正式提交

```bash
apkpub publish --app com.example.app --apk ./app-release.apk \
  --channels huawei,mi --desc "修复启动闪退" --strict-preflight
```

在交互终端核对摘要后确认。`--strict-preflight` 会在本次正式任务中再次检查全部目标，任一预检失败都不会开始上传。

> **注意**　`--yes`、`--json` 或无交互终端时不会提示确认。只想检查时务必加 `--dry-run`。

### 5. 查看结果

```bash
apkpub history --app com.example.app --limit 10
apkpub status --app com.example.app --channels huawei,mi
```

`history` 查看本机的提交记录，`status` 查询市场当前的审核进度。提交成功后仍需等待市场审核。如有失败或结果未知，先保留任务 ID，按 [失败恢复](#失败恢复) 处理。

## 命令速查

| 命令 | 用途 |
| --- | --- |
| `apkpub init` | 创建应用配置 |
| `apkpub info <apk>` | 解析 APK 文件，读取包名、版本和大小 |
| `apkpub channels` | 列出内置市场及凭证字段 |
| `apkpub config list / get / set / ui / export / import` | 管理本地应用配置 |
| `apkpub doctor --app <id>` | 体检配置和凭证 |
| `apkpub status --app <id>` | 查询市场审核状态，可用 `--channels` 筛选 |
| `apkpub publish --app <id> --apk <path>` | 预检、提交版本或重试失败渠道 |
| `apkpub history` | 按应用或任务 ID 查询本机正式发布记录 |
| `apkpub describe --json` | 获取命令、渠道、错误码、结果结构和推荐工作流 |
| `apkpub skill status` | 查看 Agent Skill 版本及本地修改 |
| `apkpub mcp` | 启动 stdio MCP 服务 |

用 `apkpub <命令> --help` 查看参数，例如 `apkpub config set --help`。

## 内置市场渠道

| 渠道 | 标识     | 凭证字段                       |
| ---- | -------- | ------------------------------ |
| 华为 | `huawei` | client_id, client_secret       |
| 荣耀 | `honor`  | client_id, client_secret       |
| 小米 | `mi`     | account, publicKey, privateKey |
| OPPO | `oppo`   | client_id, client_secret       |
| VIVO | `vivo`   | access_key, access_secret      |
| 应用宝 | `yyb`  | user_id, access_secret, app_id |

多渠道包文件名标识（默认）：HUAWEI / HONOR / MI / OPPO / VIVO / YYB

应用宝说明：

- 在[腾讯应用开放平台](https://app.open.qq.com/p/home)「账号 → 账号管理 → API 发布接口」申请开通，获得 `access_secret`；`user_id` 须为主账号。
- 只支持更新已上架的应用，首次发布须在后台手动完成。
- 开放 API 不返回线上版本号，`status` 只显示审核状态，版本号由应用宝服务端校验。
- APK 只含 64 位 so（arm64-v8a）时，需在渠道参数中设置 `apk64_only=true`。

## 配置管理

每个应用独立存放在 `~/.apkpub/apps/{applicationId}.json`。使用 `apkpub config list` 查找应用，使用 `apkpub config get com.example.app --json` 查看脱敏配置。

### 可视化配置

```bash
apkpub config ui com.example.app
```

已有配置可在浏览器中编辑，保存后写入本地。服务只监听 `127.0.0.1`，默认随机选端口。可用 `--port 8080` 指定端口，`--no-open` 禁止自动打开浏览器。终端输出的地址带有访问令牌，请勿分享。编辑完成后按 Ctrl+C 退出。

### 非交互初始化

以下 Bash 示例适用于新应用或全新的 CI 环境。已有配置请使用 `config set` 或 `config ui` 修改，避免重新初始化覆盖配置。

```bash
apkpub init --name "我的应用" --app com.example.app \
  --channels huawei,mi --json </dev/null
```

也可用 `--apk ./app-release.apk` 代替 `--app`。`init --json` 只控制输出格式，示例通过重定向标准输入避免终端询问凭证。非交互模式下省略 `--channels` 将不会启用任何市场。

核对输出中的 `config.channels`，按 `nextSteps.requiredEnv` 设置环境变量。配置保存的是变量占位符。华为和小米需要的变量见 [CI 集成](#ci-集成)。

### 修改渠道

```bash
# 添加或启用 OPPO，使用单引号保留变量占位符
apkpub config set com.example.app --channel oppo --enable true \
  --param 'client_id=${OPPO_CLIENT_ID}' --param 'client_secret=${OPPO_CLIENT_SECRET}'

# 暂停向 OPPO 分发，保留已配置的参数
apkpub config set com.example.app --channel oppo --enable false
```

`--param` 可以重复传入。配置中渠道名去除首尾空白后须非空且唯一。`config set` 可新增内置市场，自定义渠道需先在 [应用配置中定义](#自定义渠道)。

### 密钥管理

优先用环境变量注入凭证。以下是渠道 `params` 的写法。

```json
{
  "params": [
    { "name": "client_id", "value": "${HUAWEI_CLIENT_ID}" },
    { "name": "client_secret", "value": "${HUAWEI_CLIENT_SECRET}" }
  ]
}
```

还支持 `keychain:account_name`（需安装 keytar）和 `enc:v2:salt:iv:authTag:cipher`（需设置 `APKPUB_MASTER_KEY`）。可读取旧格式 `enc:iv:authTag:cipher`。明文凭证会触发告警。

### 导出与导入

```bash
apkpub config export com.example.app -o config.json
```

默认导出会剥离密钥及 URL 中的用户信息、查询串和片段。迁移时补齐必要的变量引用、认证头和 URL 参数，确认目标包名后再导入。

```bash
apkpub config import config.json
apkpub doctor --app com.example.app
```

## 发布参数

| 参数 | 行为 |
| --- | --- |
| `--app <id>`、`--apk <path>` | 必填。包名须与 APK 一致，路径可以是文件或目录 |
| `--channels <names>` | 逗号分隔。普通发布省略时选择全部启用渠道，重试时只能缩小原失败范围 |
| `--desc <text>` | 更新说明。仅当配置中有非空 `extension.updateDesc` 时可省略，预检也适用 |
| `--dry-run` | 仅执行预检，不占用正式发布锁 |
| `--strict-preflight` | 正式发布时，所有目标通过预检才开始上传 |
| `--parallel [n]` | 默认串行，`--parallel 2` 最多并发两个渠道，仅传 `--parallel` 则全部并行 |
| `--retry-failed <publishId>` | 仅重试指定正式任务中符合条件的失败渠道 |
| `--yes` | 跳过交互确认 |
| `--json`、`--no-progress` | 输出 JSON、关闭进度显示 |
| `--debug` | 在 stderr 输出选中文件、APK 信息及线上状态 |

指定渠道时名称不能为空或重复。全量操作遇到未知的已启用市场会报错，可显式指定有效渠道。默认按渠道独立检查和上传，若要求全部通过才开始，请使用 `--strict-preflight`。**上传开始后，其他渠道失败不会回滚已提交的版本。**

### 多渠道包

单文件模式下各渠道共用一个 APK。每个渠道有独立安装包时，设置 `enableChannel: true` 并传入目录。

```text
apks/
├── app-HUAWEI-release.apk
└── app-MI-release.apk
```

```bash
apkpub publish --app com.example.app --apk ./apks/ \
  --channels huawei,mi --parallel 2 --desc "修复启动闪退" --dry-run
```

每个渠道按 `fileNameIdentify` 在文件名中做不区分大小写的子串匹配，必须唯一命中。市场可通过 `--param 'fileNameIdentify=自定义标识'` 覆盖默认值，自定义渠道默认使用渠道名。标识不能为空白。核对匹配结果后，将 `--dry-run` 换成 `--strict-preflight` 正式发布。

## 发布结果

使用 `--json` 时，JSON 写入 stdout，进度和日志写入 stderr。以下示例中，两个渠道均通过预检，随后华为已提交，小米鉴权失败，进程返回 4。

```json
{
  "ok": false,
  "dryRun": false,
  "publishId": "019b1d4c-4600-7000-8000-000000000001",
  "startedAt": "2025-12-15T00:00:00.000Z",
  "durationMs": 38200,
  "results": [
    { "name": "huawei", "label": "华为", "status": "success" },
    {
      "name": "mi",
      "label": "小米",
      "status": "failed",
      "retryable": false,
      "error": { "code": "CHANNEL_UPLOAD_FAILED", "step": "上传Apk", "message": "上传Apk失败: 鉴权失败", "retryable": false }
    }
  ],
  "summary": { "total": 2, "success": 1, "failed": 1, "skipped": 0 }
}
```

整体参数或配置错误可能只有顶层 `error`，没有 `results`。进入渠道后要逐项检查 `results[].status`。`summary.success` 包含预检通过的渠道，判断是否实际上传还要看 `dryRun`。

## 失败恢复

| 渠道结果 | 下一步 |
| --- | --- |
| `dry_run` | 仅预检通过，无正式历史。预检返回的 ID 不能用于重试 |
| `success` | 市场已提交或自定义渠道已上传，勿重复提交 |
| `failed` | 查看 `error.code` 和失败步骤。修复后只重试明确失败且符合条件的渠道 |
| `skipped` | 若为 `strict_preflight_blocked`，整批未开始上传，修复后按原目标重新预检并提交。失败重试不会包括跳过项 |
| `unknown` | 先核实市场或存储后台，禁止直接重发。`ok=false`，`summary.unknown` 给出未知数量 |

最终提交断连、超时或响应无法判定时可能返回 `SUBMIT_RESULT_UNKNOWN`。市场最终提交和自定义 HTTP 上传收到 3xx 时不会跟随重定向，结果记为 `unknown`。请将自定义上传地址设为最终 URL。

### 只重试失败渠道

沿用上面的例子，先将 `PUBLISH_ID` 换成实际正式任务的 `publishId`。在执行原任务的机器上查询历史，核对包名、`completed: true` 和失败渠道。

```bash
PUBLISH_ID="019b1d4c-4600-7000-8000-000000000001"
apkpub history --app com.example.app --id "$PUBLISH_ID" --json
```

修复小米凭证后，先对小米进行重试预检。

```bash
apkpub publish --app com.example.app --apk ./app-release.apk \
  --channels mi --desc "修复启动闪退" --retry-failed "$PUBLISH_ID" --dry-run
```

核对通过后去掉 `--dry-run`，保留 `--retry-failed` 和 `--channels mi` 正式重试。

- 重试会重新读取当前配置，仍需提供 APK 和更新描述。原记录有 SHA-256 时必须使用内容相同的 APK。换包时应针对仍需发布的目标创建新任务。
- 同一失败记录的每个渠道只能进入一次重试上传。新任务的 `retryOf` 指向原任务。若再次失败，查看该渠道的 `attempted`，已进入上传时用新 ID，仅重试预检失败时仍用原 ID。
- `PUBLISH_LOCKED` 不可直接重试。先检查已有任务。遇到中断、历史缺失或 `completed: false` 时，结合审计和渠道后台核实，仅对确认未提交的目标单独发起新任务。

<details>
<summary>本机锁、历史记录和 APK 快照</summary>

- 正式发布按包名和渠道加锁。共用配置目录的并发任务可能收到 `PUBLISH_LOCKED`，锁心跳停止两分钟后可回收。不同 CI 主机需在流水线中设置互斥。
- `~/.apkpub/history/` 按开始时间倒序查询，默认 20 条，`--limit` 为 1–100。历史包含渠道结果、错误码、可用的版本号和文件摘要，不保存下载链接、更新描述或凭证。每个渠道结束后串行保存进度并释放对应锁。已占用重试名额但尚未调用上传时取消，会归还名额。
- 正式发布在系统临时目录为每个源路径创建只读 APK 快照，同一路径共用快照并保留原文件名。请预留复制空间。严格模式会在上传前统一复核快照和锁状态。任务结束时自动清理，强制终止可能留下 `apkpub-snapshot-*` 目录。仅预检不复制文件。

</details>

## 自定义渠道

将下面的渠道对象加入应用配置的 `channels` 数组，替换示例地址和凭证引用。发布时使用配置中的 `name`，例如 `--channels myOss,myCdn`。自定义渠道的 `status` 为 `n/a`，上传结果请在对应服务核实。

### 阿里云 OSS

示例使用 STS。也可将 `auth.mode` 设为 `ak`，并通过 `accessKeyId` 和 `accessKeySecret` 引用环境变量。

```json
{
  "name": "myOss",
  "type": "custom",
  "enable": true,
  "uploadType": "oss",
  "fileNameIdentify": "myOss",
  "endpoint": "https://oss-cn-beijing.aliyuncs.com",
  "bucket": "my-bucket",
  "auth": {
    "mode": "sts",
    "stsTokenUrl": "https://your-api.com/v1/getSTSToken",
    "signKey": "${STS_SIGN_KEY}",
    "contextB": "{}"
  },
  "objectKeyTemplate": "apps/{appId}/{fileName}",
  "downloadUrlTemplate": "https://cdn.example.com/{objectKey}"
}
```

### HTTP 上传

默认用 PUT 发送 APK 文件。使用 POST 时通过 multipart 表单上传，`formField` 默认为 `file`。可通过 `headers` 设置请求头。

```json
{
  "name": "myCdn",
  "type": "custom",
  "enable": true,
  "uploadType": "http",
  "uploadUrl": "https://cdn.example.com/upload/{objectKey}",
  "method": "PUT",
  "objectKeyTemplate": "apps/{appId}/{fileName}",
  "downloadUrlTemplate": "https://cdn.example.com/{objectKey}"
}
```

### 模板与校验

自定义渠道的 `doctor` 检查本地必填配置并使用示例值检查模板，`--dry-run` 使用实际 APK 信息渲染模板。两者都不会向自定义渠道上传文件或验证远端写权限。预检成功和失败均不写入正式发布审计。

OSS 对象名称渲染后不能为空或全为空白字符。HTTP 直传不使用对象名称时可将 `objectKeyTemplate` 设为空字符串。对象路径模板支持 `{appId}`、`{versionName}`、`{versionCode}`、`{fileName}`。上传和下载地址还支持 `{objectKey}`。未知或不完整的占位符会报错。下载地址不能为空，可填写 HTTP/HTTPS 地址或相对路径（如 `releases/{fileName}` 或 `{objectKey}`）。

## AI Agent

### 使用 Skill

安装后可在支持 Skill 的 Agent 中直接描述任务，例如：

- “检查 ./app-release.apk 的包名和版本，预检华为、小米，先不要上传。”
- “把这个 APK 发布到华为和小米，更新说明为修复启动闪退。预检通过后让我确认。”
- “检查上次发布历史，列出失败和结果未知的渠道，说明哪些可以重试。”

[using-apkpub-cli](skills/using-apkpub-cli/SKILL.md) 包含预检、确认、汇报和恢复流程。按需查看 [配置与密钥](skills/using-apkpub-cli/references/configuration.md)、[选包与渠道](skills/using-apkpub-cli/references/channels.md)、[错误处理](skills/using-apkpub-cli/references/troubleshooting.md) 和 [MCP 调用](skills/using-apkpub-cli/references/mcp.md)。

### Skill 自动同步

随包附带 skill `using-apkpub-cli`（指导 Agent 如何调用 apkpub），会自动同步到已检测到的 Agent skills 目录：`~/.agents/skills/`、`~/.cursor/skills/`、`~/.hermes/skills/`、`~/.claude/skills/`（仅当对应配置目录存在时安装）。

- **安装 / 升级时**：npm 通过 `postinstall` 自动同步。
- **首次运行时**：pnpm 10、bun 默认不执行依赖的安装脚本，或者 Agent 是在 apkpub 之后安装的，此时运行 `skill` 以外的命令会自动补齐（只在 skill 版本与 CLI 不一致时写入，提示输出到 stderr，不影响 `--json`）。`CI=true` 会跳过启动时同步。如还要跳过安装脚本同步，请设置 `APKPUB_SKIP_SKILL_INSTALL=1`。
- **卸载后不会被装回**：`skill uninstall` 会在 `~/.apkpub/skill-state.json` 记录关闭自动同步，之后运行其他命令或升级都不会重新安装；再次执行 `apkpub skill install` 即可恢复。
- **不会覆盖你的修改**：skill 目录里的 `.apkpub-skill.json` 记录了安装的版本和文件哈希。你改过的文件不会被覆盖（会给出提示），你自己添加的文件不会被删除；新版本移除的文件只在未被修改时清理。符号链接不会被覆盖或删除，清单中指向 skill 目录之外的路径会被忽略。
- **部分升级**：发生冲突时保留原版本和冲突文件的原始哈希，其他文件单独更新。检查 `apkpub skill install --json` 返回的 `results[].conflicts`，合并修改后再次安装。若决定替换本地普通文件，使用 `--force` 先备份再同步。

| 命令 | 用途 |
| --- | --- |
| `apkpub skill status` | 查看各 Agent 的安装状态与版本 |
| `apkpub skill install` | 手动安装或更新 |
| `apkpub skill install --force` | 先备份为 `.bak`，再替换本地修改过的普通文件 |
| `apkpub skill install --all` | 为所有支持的 Agent 安装，即使未检测到配置目录 |
| `apkpub skill uninstall` | 卸载并关闭自动同步，保留自行添加或修改的文件 |

可用环境变量控制：

- `APKPUB_SKIP_SKILL_INSTALL=1`：跳过同步（安装时与运行时）。
- `APKPUB_FORCE_SKILL_INSTALL=1`：安装时为所有支持的 Agent 创建目录并安装（同 `--all`）。
- `APKPUB_SKILL_DIRS=/path/a,/path/b`：追加自定义安装根目录。

### 命令自发现与 MCP

```bash
# 机器可读自描述
apkpub describe --json

# MCP Server 模式
apkpub mcp
```

MCP 暴露工具：`apkpub_describe`、`apkpub_info`、`apkpub_status`、`apkpub_preflight`、`apkpub_publish`、`apkpub_history`、`apkpub_doctor`

**v0.2.0 迁移**：先调用 `apkpub_preflight` 或使用 `apkpub_publish` 的 `dryRun: true`。向用户展示目标、版本和更新说明，取得明确同意后再调用 `apkpub_publish` 并传入 `confirmPublish: true`。严格预检和重试分别使用 `strictPreflight` 与 `retryFailed`。确认字段由调用方提供，服务端不会弹出确认窗口。

发布时 `channels` 必须是非空且无重复名称的数组，省略时使用默认范围。工具返回后先检查 `isError`，再检查 `structuredContent` 中的 `ok` 和逐渠道结果。

### Cursor MCP 配置示例

```json
{
  "mcpServers": {
    "apkpub": {
      "command": "apkpub",
      "args": ["mcp"]
    }
  }
}
```

## CI 集成

以下 GitHub Actions 作业片段适用于全新的 Linux 运行器。假设已安装 Node.js 20+，并已将签名包准备到 `./app-release.apk`。把五个凭证变量配置到仓库或环境的 Secrets 中。仅在已获发布授权的作业中运行最后一步。

```yaml
concurrency:
  group: apkpub-com-example-app
  cancel-in-progress: false

steps:
  - name: 安装 CLI 并初始化发布配置
    shell: bash
    run: |
      npm install -g apkpub-cli
      apkpub init --name "我的应用" --app com.example.app \
        --channels huawei,mi --json </dev/null
      apkpub info ./app-release.apk --json

  - name: 体检、预检并提交
    shell: bash
    env:
      HUAWEI_CLIENT_ID: ${{ secrets.HUAWEI_CLIENT_ID }}
      HUAWEI_CLIENT_SECRET: ${{ secrets.HUAWEI_CLIENT_SECRET }}
      MI_ACCOUNT: ${{ secrets.MI_ACCOUNT }}
      MI_PUBLICKEY: ${{ secrets.MI_PUBLICKEY }}
      MI_PRIVATEKEY: ${{ secrets.MI_PRIVATEKEY }}
    run: |
      set -euo pipefail
      apkpub doctor --app com.example.app --json
      args=(--app com.example.app --apk ./app-release.apk
            --channels huawei,mi --desc "修复启动闪退" --json --no-progress)
      apkpub publish "${args[@]}" --dry-run
      apkpub publish "${args[@]}" --strict-preflight > publish-result.json
```

发布结果保存在 `publish-result.json`，失败时也应保留该文件并检查逐渠道状态。临时运行器销毁后，本机历史不会自动迁移到下一次运行。若要跨作业重试，需安全持久化并恢复 `~/.apkpub/history/`（含重试占用记录），同时保留原 APK。避免在没有核实结果时整批重跑。

## 退出码

| 码 | 含义 |
| --- | --- |
| 0 | 命令成功。预检通过也会返回 0 |
| 1 | 内部错误 |
| 2 | 参数、配置或密钥等命令级错误 |
| 3 | 全部发布目标均因 `VERSION_TOO_LOW` 失败 |
| 4 | 发布有成功且有失败或未知，或市场查询部分失败，或 Skill 安装出现目标错误 |
| 5 | 发布无成功且有失败或未知（退出码 3 除外），或可查询市场全部失败，或 `doctor` 存在未通过项 |
| 130 | 在发布确认时取消，或再次按 Ctrl+C 强制退出 |

## 常见问题

**为什么预检通过，正式提交仍可能失败？**

预检后市场状态、文件或锁可能变化，实际上传和远端审核也可能失败。多渠道可用 `--strict-preflight` 在上传前集中复核。

**为什么目录里有 APK，却提示找不到或匹配多个文件？**

确认 `enableChannel` 已开启，再核对每个渠道的文件名标识。`APK_NOT_FOUND` 或 `APK_AMBIGUOUS` 时可用 `--debug --dry-run` 排查，也可直接指定单个文件。

**为什么查看配置时密钥为空？**

`config get` 会脱敏。先在实际运行环境中执行 `doctor`，检查环境变量和凭证来源，避免把脱敏结果直接写回配置。

**为什么发布时没有确认提示？**

`--json`、`--yes`、`--dry-run` 和无 TTY 环境均不会提示。自动化流程需要在调用正式发布前完成授权。

## 安全说明

- 配置目录权限：`~/.apkpub/` 0700，配置文件 0600
- 自定义请求头按名称脱敏，默认清空 `X-Signature`、`X-Auth`、`X-Credential`、`X-Sign` 等认证字段的值，保留 `X-Trace` 等普通请求头。分享配置前请检查业务自定义字段。
- `config get` 和默认的 `config export` 会剥离密钥，移除渠道 URL 中的用户信息、查询串及片段。重新导入时需要补齐这些值，包括普通查询参数。
- 日志会过滤常见敏感信息。分享结果前请检查下载链接、签名参数和调试信息
- 自定义渠道 URL 默认推荐 HTTPS；HTTP 仅作为显式兼容路径保留，并会输出安全警告
- 自定义渠道 URL 会阻止 localhost、私网地址与解析到内网的域名（SSRF 防护）

完整安全策略与漏洞上报方式见 [SECURITY.md](SECURITY.md)。

## 开发

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

## 贡献

欢迎提交 Issue 与 Pull Request！参与前请阅读：

- [贡献指南 CONTRIBUTING.md](CONTRIBUTING.md)
- [行为准则 CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [更新日志 CHANGELOG.md](CHANGELOG.md)

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源，详见 [NOTICE](NOTICE)。
