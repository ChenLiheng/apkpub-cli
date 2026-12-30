# apkpub-cli

[![npm version](https://img.shields.io/npm/v/apkpub-cli.svg)](https://www.npmjs.com/package/apkpub-cli)
[![npm downloads](https://img.shields.io/npm/dm/apkpub-cli.svg)](https://www.npmjs.com/package/apkpub-cli)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

APK 多市场分发 CLI 工具。支持将已签名的 APK 一键发布到华为、小米、OPPO、VIVO、荣耀、应用宝应用市场，以及可配置的自定义上传渠道（阿里云 OSS / 通用 HTTP）。面向 CI/CD、本地命令行与 AI Agent（内置 MCP server）。

## 安装

通过 npm 或 pnpm 全局安装：

```bash
npm i apkpub-cli
# 或
pnpm add -g apkpub-cli
```

## 快速开始

### 1. 创建应用配置

```bash
# 交互式
apkpub init

# 非交互式（CI/Agent）
apkpub init --name "我的应用" --app com.example.app --channels huawei,mi
```

### 2. 解析 APK

```bash
apkpub info ./app-release.apk
apkpub info ./app-release.apk --json
```

### 3. 查询市场状态

```bash
apkpub status --app com.example.app
apkpub status --app com.example.app --channels huawei,mi --json
```

### 4. 发布 APK

```bash
# 单包模式
apkpub publish --app com.example.app --apk ./app-release.apk \
  --channels huawei,mi --desc "修复已知问题" --yes

# 多渠道包模式（目录下按文件名标识匹配）
apkpub publish --app com.example.app --apk ./apks/ \
  --channels huawei,mi,oppo,vivo,honor --desc "版本更新"

# 预检模式（不实际上传）
apkpub publish --app com.example.app --apk ./app.apk --desc "修复已知问题" --dry-run --json
```

省略 `--channels` 会选择全部启用渠道。指定的名称不能为空或重复，MCP 发布也拒绝空数组。配置中的渠道名称去除首尾空白后须非空且唯一。目录选包时，文件名标识不能为空或全为空格。全量发布遇到未知的启用市场会报错，显式选择有效渠道仍可发布。

自定义渠道的 `doctor` 检查本地必填配置并使用示例值检查模板，`--dry-run` 使用实际 APK 信息渲染模板。两者都不会向自定义渠道上传文件或验证远端写权限。预检成功和失败均不写入正式发布审计。

OSS 对象名称渲染后不能为空或全为空白字符。HTTP 直传不使用对象名称时可将 `objectKeyTemplate` 设为空字符串。对象路径模板支持 `{appId}`、`{versionName}`、`{versionCode}`、`{fileName}`。上传和下载地址还支持 `{objectKey}`。未知或不完整的占位符会报错。下载地址不能为空，可填写 HTTP/HTTPS 地址或相对路径（如 `releases/{fileName}` 或 `{objectKey}`）。

在终端交互运行时，`publish` 会先展示发布摘要并请求确认；传 `--yes`、`--json`、`--dry-run` 或在无 TTY 的 CI 环境中不会提示。`--debug` 输出选中的文件、APK 信息与线上状态等调试日志（stderr）。

### 5. 配置体检

```bash
apkpub doctor --app com.example.app --json
```

## 配置管理

配置文件位于 `~/.apkpub/apps/{applicationId}.json`。

```bash
apkpub config list
apkpub config get com.example.app
apkpub config export com.example.app -o config.json   # 默认剥离密钥
apkpub config import config.json
```

## 密钥管理

优先级：`环境变量 > keychain > 加密文件 > 明文（告警）`

```json
{
  "params": [
    { "name": "client_secret", "value": "${HUAWEI_CLIENT_SECRET}" },
    { "name": "privateKey", "value": "keychain:mi_private_key" }
  ]
}
```

- 环境变量：`${VAR_NAME}`
- Keychain：`keychain:account_name`（需安装 keytar）
- 加密文件：`enc:iv:authTag:cipher`（需设置 `APKPUB_MASTER_KEY`）

## 自定义渠道（通用上传）

支持 OSS 和 HTTP 两种上传方式，可配置多个自定义渠道：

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

HTTP 上传示例：

```json
{
  "name": "myCdn",
  "type": "custom",
  "enable": true,
  "uploadType": "http",
  "uploadUrl": "https://cdn.example.com/upload/{fileName}",
  "method": "PUT",
  "objectKeyTemplate": "apps/{appId}/{fileName}",
  "downloadUrlTemplate": "https://cdn.example.com/{objectKey}"
}
```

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

## Agent / MCP 集成

```bash
# 机器可读自描述
apkpub describe --json

# MCP Server 模式
apkpub mcp
```

MCP 暴露工具：`apkpub_describe`、`apkpub_info`、`apkpub_status`、`apkpub_publish`、`apkpub_doctor`

#### Agent Skill 自动同步

随包附带 skill `using-apkpub-cli`（指导 Agent 如何调用 apkpub），会自动同步到已检测到的 Agent skills 目录：`~/.agents/skills/`、`~/.cursor/skills/`、`~/.hermes/skills/`、`~/.claude/skills/`（仅当对应配置目录存在时安装）。

- **安装 / 升级时**：npm 通过 `postinstall` 自动同步。
- **首次运行时**：pnpm 10、bun 默认不执行依赖的安装脚本，或者 Agent 是在 apkpub 之后安装的，此时运行任意 `apkpub` 命令会自动补齐（只在 skill 版本与 CLI 不一致时写入，提示输出到 stderr，不影响 `--json`）。CI 环境（`CI=true`）不自动同步。
- **卸载后不会被装回**：`skill uninstall` 会在 `~/.apkpub/skill-state.json` 记录关闭自动同步，之后运行其他命令或升级都不会重新安装；再次执行 `apkpub skill install` 即可恢复。
- **不会覆盖你的修改**：skill 目录里的 `.apkpub-skill.json` 记录了安装的版本和文件哈希。你改过的文件不会被覆盖（会给出提示），你自己添加的文件不会被删除；新版本移除的文件只在未被修改时清理。符号链接不会被覆盖或删除，清单中指向 skill 目录之外的路径会被忽略。

```bash
apkpub skill status              # 查看各 Agent 的安装状态与版本
apkpub skill install             # 手动安装 / 更新
apkpub skill install --force     # 覆盖被修改过的文件（先备份为 .bak）
apkpub skill install --all       # 为所有支持的 Agent 安装，即使未检测到
apkpub skill uninstall           # 卸载并关闭自动同步（保留你添加或修改过的文件）
```

可用环境变量控制：

- `APKPUB_SKIP_SKILL_INSTALL=1`：跳过同步（安装时与运行时）。
- `APKPUB_FORCE_SKILL_INSTALL=1`：安装时为所有支持的 Agent 创建目录并安装（同 `--all`）。
- `APKPUB_SKILL_DIRS=/path/a,/path/b`：追加自定义安装根目录。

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

## CI 集成示例

```yaml
- name: Publish APK
  env:
    HUAWEI_CLIENT_SECRET: ${{ secrets.HUAWEI_CLIENT_SECRET }}
    MI_PRIVATE_KEY: ${{ secrets.MI_PRIVATE_KEY }}
  run: |
    apkpub publish \
      --app com.example.app \
      --apk ./build/outputs/apk/release/ \
      --channels huawei,mi \
      --desc "CI 自动发布" \
      --yes --json --no-progress
```

## 退出码

| 码  | 含义                     |
| --- | ------------------------ |
| 0   | 全部成功                 |
| 1   | 内部错误                 |
| 2   | 参数/配置/密钥错误       |
| 3   | 版本校验失败             |
| 4   | 部分渠道失败             |
| 5   | 全部失败                 |
| 130 | 用户取消                 |

`status` 同样遵循上表：部分渠道查询失败返回 4，全部失败返回 5；`doctor` 存在未通过的渠道时返回 5。`publish` 在确认提示中选择「否」或再次按 Ctrl+C 强制退出时返回 130。

## 开发

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

## 安全说明

- 配置目录权限：`~/.apkpub/` 0700，配置文件 0600
- 自定义请求头按名称脱敏，默认清空 `X-Signature`、`X-Auth`、`X-Credential`、`X-Sign` 等认证字段的值，保留 `X-Trace` 等普通请求头。分享配置前请检查业务自定义字段。
- `config get` 和默认的 `config export` 会剥离密钥，移除渠道 URL 中的用户信息、查询串及片段。重新导入时需要补齐这些值，包括普通查询参数。
- 日志与 JSON 输出自动脱敏
- 自定义渠道 URL 默认推荐 HTTPS；HTTP 仅作为显式兼容路径保留，并会输出安全警告
- 自定义渠道 URL 会阻止 localhost、私网地址与解析到内网的域名（SSRF 防护）

完整安全策略与漏洞上报方式见 [SECURITY.md](SECURITY.md)。

## 贡献

欢迎提交 Issue 与 Pull Request！参与前请阅读：

- [贡献指南 CONTRIBUTING.md](CONTRIBUTING.md)
- [行为准则 CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [更新日志 CHANGELOG.md](CHANGELOG.md)

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源，详见 [NOTICE](NOTICE)。
