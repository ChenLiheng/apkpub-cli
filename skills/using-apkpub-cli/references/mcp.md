# MCP 调用

通过 `apkpub mcp` 启动 stdio 服务。读取工具定义，按下表调用。问号表示可省略。

| 工具 | 参数 |
| --- | --- |
| `apkpub_describe` | 无 |
| `apkpub_info` | apk |
| `apkpub_status` | app, channels? |
| `apkpub_doctor` | app |
| `apkpub_history` | app?, id?, limit? |
| `apkpub_preflight` | app, apk, desc?, channels?, retryFailed?, parallel? |
| `apkpub_publish` | app, apk, desc?, channels?, retryFailed?, parallel?, strictPreflight?, dryRun?, confirmPublish? |

1. 先查询配置和目标状态。`channels` 使用非空且无重复名称的字符串数组。`parallel` 为正整数。
   只有配置了非空 `extension.updateDesc` 才可省略 `desc`。重试前查历史，`retryFailed` 为正式任务 UUID。
2. 用 `apkpub_preflight` 预检，兼容方式为 `apkpub_publish` 传 `dryRun: true`。
   仅预检时不要传正式确认。预检示例参数如下。

```json
{"app":"com.example.app","apk":"./app.apk","channels":["huawei","mi"],"desc":"修复启动闪退"}
```

3. 预检全部通过且用户明确同意后，保持目标和内容不变，调用 `apkpub_publish`。
   正式发布必须传 `confirmPublish: true`，多渠道建议 `strictPreflight: true`。
4. `isError: true` 时读取 `content` 文本中的 `error` 和 `code`。否则读取 `structuredContent`，
   缺失时解析文本 JSON。工具正常返回也可能有 `ok=false`，按主流程核对每个结果。
   `status` 使用 `channel`、`reviewState`、`lastVersionCode`、`lastVersionName` 等字段，
   `versionUnavailable` 时忽略版本，自定义渠道返回 `state: "n/a"`。体检失败看 `checks[].error`。
