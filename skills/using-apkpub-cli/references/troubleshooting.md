# 错误处理

CLI 整体失败先读 `error.code`。发布逐渠道错误在 `results[].error.code`，历史中为
`records[].results[].code`。排查时可在预检加 `--debug`，仅分享脱敏后的必要信息。

| 退出码 | 判断 |
| --- | --- |
| 0 | 命令成功，结合 dryRun 和逐渠道状态判断是否实际提交 |
| 1 | 内部错误，检查 stderr 和历史 |
| 2 | 参数、配置或密钥等命令级错误 |
| 3 | 所有发布目标均因版本号过低失败 |
| 4 | 发布有成功且有失败或未知，或 status 部分查询失败。skill install 也可能报告目标安装错误 |
| 5 | 发布无成功且有失败或未知（全为版本过低除外），或 status 可查询市场全失败，或 doctor 存在未通过项 |
| 130 | 拒绝交互确认或强制中断。中断后先核实已执行的操作 |

## 逐项处理

| 错误码 | 下一步 |
| --- | --- |
| `CONFIG_NOT_FOUND` | 查看 [配置指南](configuration.md)，确认包名后再初始化 |
| `CONFIG_INVALID` / `CHANNEL_NOT_FOUND` | 核对配置结构、渠道名、启用状态和模板 |
| `SECRET_RESOLVE_FAILED` / `CHANNEL_AUTH_FAILED` | 检查变量、Keychain、主密钥或渠道授权，修复后体检 |
| `INVALID_ARGUMENT` | 核对描述、包名、目标列表、重试资格与文件摘要 |
| `APK_PARSE_FAILED` / `APK_NOT_FOUND` / `APK_AMBIGUOUS` | 检查文件可读性、目录模式与唯一匹配 |
| `VERSION_TOO_LOW` | 新包 versionCode 须高于线上，按新任务预检 |
| `CHANNEL_STATE_FAILED` / `CHANNEL_NOT_SUBMITTABLE` | 查询市场状态，待可提交后再预检 |
| `PUBLISH_LOCKED` | 同应用同渠道已有本机任务，核实其结果，不删除锁或直接重试 |
| `SUBMIT_RESULT_UNKNOWN` | 核实市场或存储后台，禁止直接重放。市场最终提交或 HTTP 上传遇 3xx 不跟随跳转，检查最终 URL |
| `NETWORK_ERROR` / `TIMEOUT` / `CHANNEL_UPLOAD_FAILED` | 先确认提交结果和失败步骤，按主流程只重试合格的失败渠道 |
| `SSRF_BLOCKED` | 改用符合要求的公网地址 |
| `PERMISSION_DENIED` / `INTERNAL` | 检查权限或脱敏日志，正式任务先核对历史 |

## Skill 同步

`apkpub skill status --json` 查看版本、自动同步开关及本地修改。
`apkpub skill install --json` 后还需检查每个目标的 `conflicts` 和 `error`。
如有冲突，保留修改并检查差异。确认需要替换后才用 `apkpub skill install --force`，普通文件会先备份。
符号链接须单独检查。再次查询状态并核对版本及文件。
