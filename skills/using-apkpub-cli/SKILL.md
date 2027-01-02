---
name: using-apkpub-cli
description: >-
  使用 apkpub CLI 或 MCP 解析已签名 APK、配置和体检渠道、查询市场审核状态、
  发布预检、多渠道分发、查询发布历史、排查中断与失败重试。用户提到 apkpub、
  APK 上架、华为、荣耀、小米、OPPO、VIVO、应用宝或自定义 OSS/HTTP 分发时使用。
---

# 使用 apkpub

首次运行 `apkpub describe --json`，核对版本、渠道、参数和结果结构。CLI 支持时使用 `--json`，
只解析 stdout，日志在 stderr。MCP 从 `apkpub_describe` 开始，按 [MCP 调用](references/mcp.md) 处理参数和返回值。

## 按用户意图选择操作

查询完成后直接汇报。只要求检查、预检或排障时，到对应步骤停止。

| 用户目标 | 操作 |
| --- | --- |
| 查看包名和版本 | `apkpub info ./app.apk --json` |
| 查内置市场与凭证字段 | `apkpub channels --json` |
| 查应用和已启用渠道 | `apkpub config list --json`，再用 `apkpub config get com.example.app --json` |
| 初始化、修改配置、排查凭证 | [配置与密钥](references/configuration.md)，运行 `apkpub doctor --app com.example.app --json` |
| 查审核进度或线上版本 | `apkpub status --app com.example.app --channels huawei,mi --json` |
| 查发布记录、排查中断、重试 | 先看下方「恢复发布」，再按 [错误处理](references/troubleshooting.md) 判断 |
| 预检或正式发布 | 执行下方「新版本发布」 |

`doctor` 检查全部启用渠道，读取 `checks[].channel/ok/message`。`status` 可限定目标，
读取 `results[].name/state/versionCode/versionName/error`。自定义渠道的 `n/a` 表示不支持查询。
市场查询的 `state=unknown` 与发布的 `status=unknown` 含义不同。

## 新版本发布

1. 确认 APK 已签名。用 `info` 读取 `applicationId`、`versionName`、`versionCode`。包名须与目标应用一致。
   目录模式逐个检查实际匹配文件，参照 [选包与渠道](references/channels.md)。
2. 用 `config get` 核对启用渠道和默认描述。缺配置时先按配置指南初始化。首次配置或凭证变更后运行 `doctor`。
   需要查询审核进度时用 `status`。预检本身也会查询支持该能力的市场。
3. 固定文件、目标渠道和更新描述。省略 `--channels` 会选择全部启用渠道，建议显式传入已核对的列表。
   名称不能为空或重复，筛选为空时停止。`--desc` 在预检和正式发布时都需要，配置有非空 `extension.updateDesc` 时可省略。
4. 先运行预检。要求 `ok=true`、`dryRun=true` 且结果逐一覆盖目标，每项均为 `dry_run`。其他情况先排查。
   预检不上传、不占用正式发布锁、不写正式历史或审计。即使返回了任务 ID，也不能用它重试。

```bash
apkpub publish --app com.example.app --apk ./app.apk \
  --channels huawei,mi --desc "修复启动闪退" --dry-run --json
```

5. 正式提交前展示摘要并取得明确同意。JSON 或无 TTY 时不会提示，`--yes` 只跳过终端提示。
   文件、渠道或描述变化后重新预检并确认。示例确认消息如下。

> 将发布 com.example.app 2.3.0 (230)，文件 app.apk，目标为华为、小米。
> 更新说明为「修复启动闪退」。预检 2/2 通过，正式发布使用严格预检。是否提交审核？

6. 按确认的参数正式执行。多渠道推荐 `--strict-preflight`，正式任务会在首个上传前复核全部目标。
   默认逐渠道预检并上传。严格预检也无法回滚已开始的上传。`--parallel [n]` 默认 1，仅传开关表示全部并行。

```bash
apkpub publish --app com.example.app --apk ./app.apk \
  --channels huawei,mi --desc "修复启动闪退" --strict-preflight --json --yes --no-progress
```

## 判断和汇报结果

先读退出码和顶层 `error`。整体失败可能没有 `results`。无可解析输出时检查脱敏后的 stderr，
正式任务失联时先查历史。逐个核对 `results[].name/status`，同时检查 `dryRun`、`ok` 和 `summary`。

| status | 应对 |
| --- | --- |
| `dry_run` | 预检通过，计入 `summary.success`，没有上传 |
| `success` | 市场提交成功或自定义上传成功。审核进度另查，禁止重复提交 |
| `unknown` | 结果未确认，`ok=false`，计入 `summary.unknown`。先查渠道后台，禁止直接重发 |
| `failed` | 读取 `error.code/message/step/retryable`，排查后按恢复流程处理 |
| `skipped` | 检查 `skipReason`。`disabled` 未启用，`strict_preflight_blocked` 见下文 |

汇报正式任务的 `publishId`、`startedAt`、`durationMs`、各渠道结果及下一步。仅在存在时读取
`summary.unknown`。不要回显凭证、签名 URL 或原始调试日志。示例汇报如下。

> 任务 <publishId> 用时 38 秒。华为已提交审核，小米鉴权失败，OPPO 提交结果未知。
> 先修复小米凭证，单独预检小米。OPPO 需核对市场后台，暂不重发。

## 恢复发布

```bash
apkpub history --app com.example.app --limit 10 --json
apkpub history --app com.example.app --id "$PUBLISH_ID" --json
```

1. 使用本机正式任务的 `publishId`。从 `records[]` 核对 `appId`、`completed` 和逐渠道 `results[]`。
   默认最近 20 条，`--limit` 范围 1–100。历史只记录错误码 `code` 等摘要，更新说明需要另行提供。
2. 收到取消要求时发送 SIGINT。中断、记录缺失、`completed=false` 或 `PUBLISH_LOCKED` 时，先查活动任务、
   审计和渠道后台。已提交的操作无法靠中断撤销。只对确认未提交且无法走失败重试的目标单独新建任务。
3. 若严格预检阻断且确认没有上传，修复后按原目标重新预检和确认，保留原有重试限制。
   `--retry-failed` 不包含被跳过的目标。任何已成功或结果未知的渠道都不得一并重发。
4. 仅选择已完成任务中明确 `failed`、未被重试占用且非锁冲突的渠道。`retryable` 是排障提示。
   重试重新读取当前配置。原记录有 `sha256` 时必须匹配，换包应对需要发布的目标新建任务。
5. 将 `PUBLISH_ID` 设为已核实的原任务 ID，先做重试预检，沿用新版本发布的通过条件。

```bash
apkpub publish --app com.example.app --apk ./app.apk --desc "修复启动闪退" \
  --retry-failed "$PUBLISH_ID" --channels mi --dry-run --json
```

取得本次重试的明确同意后，再执行正式重试，多渠道加 `--strict-preflight`。

```bash
apkpub publish --app com.example.app --apk ./app.apk --desc "修复启动闪退" \
  --retry-failed "$PUBLISH_ID" --channels mi --json --yes --no-progress
```

每条失败记录的每个渠道只能进入一次正式重试上传。新任务的 `retryOf` 指向原任务。
若重试仍失败，按渠道查新记录的 `attempted`。已进入上传则使用新 ID，仅预检失败则仍用原 ID。
禁止自动循环重试。
