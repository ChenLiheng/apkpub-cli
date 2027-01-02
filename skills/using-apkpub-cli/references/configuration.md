# 配置与密钥

先运行 `apkpub config list --json` 和 `apkpub config get com.example.app --json`。
配置保存在 `~/.apkpub/apps/{applicationId}.json`。查询仅展示脱敏值，不能由空字符串推断密钥未保存。

## 创建与修改

仅当配置不存在且用户要配置时才初始化。已有配置用 `config set` 局部修改。
在非交互进程中提供名称、包名或 APK、明确的市场列表。省略渠道会生成空列表。
`init --json` 只控制输出，在终端下还可能提示输入。以下 POSIX 示例关闭标准输入以避免交互。

```bash
apkpub init --name "示例应用" --apk ./app.apk --channels huawei,mi --json </dev/null
```

也可用 `--app com.example.app` 代替 `--apk`。核对 `config.channels` 与目标是否一致。
读取 `nextSteps.requiredEnv`，提示用户在运行环境中设置所列变量，不索取明文。可选参数按需添加。

```bash
apkpub config set com.example.app --channel oppo --enable true \
  --param 'client_id=${OPPO_CLIENT_ID}' --param 'client_secret=${OPPO_CLIENT_SECRET}' --json
apkpub doctor --app com.example.app --json
```

用单引号保留占位符。优先使用 `${VAR_NAME}`，也支持 `keychain:account_name`（需 keytar）
及 `enc:v2:salt:iv:authTag:cipher`（需设置 `APKPUB_MASTER_KEY`）。避免明文、打印环境变量或泄漏请求头。

## 迁移

`apkpub config export com.example.app --output ./app-config.json` 默认移除敏感字段、
URL 用户信息、查询串和片段。检查并补齐凭证引用、签名参数及认证头，再用
`apkpub config import ./app-config.json` 导入。先确认目标应用和覆盖范围，随后体检并预检。
导入导出不支持 `--json`。自定义渠道须在应用配置中定义，见 [渠道说明](channels.md)。
