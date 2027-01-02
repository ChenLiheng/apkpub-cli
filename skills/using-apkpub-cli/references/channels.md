# 选包与渠道

## 单文件和目录

单文件供所有指定目标使用。传目录时要求 `enableChannel: true`，每个目标按
`fileNameIdentify` 在文件名中做不区分大小写的子串匹配，必须唯一命中。标识不能为空白。
市场通过 `params` 覆盖标识，自定义渠道默认使用渠道名。核对每个实际文件的包名与版本，
避免短标识误匹配。`info` 只接收文件。

```bash
apkpub info ./out/app-HUAWEI.apk --json
apkpub info ./out/app-MI.apk --json
apkpub publish --app com.example.app --apk ./out/ --channels huawei,mi --desc "修复启动闪退" --dry-run --json
```

## 内置市场

华为 `huawei`、荣耀 `honor`、小米 `mi`、OPPO `oppo`、VIVO `vivo`、应用宝 `yyb`。
默认文件标识为对应大写名称。通过 `describe` 的 `channels[].credentialFields` 获取必填项和环境变量。
配置名去除首尾空白后须非空且唯一。全量操作遇到未知的已启用市场时，修复配置或明确选择有效目标。

应用宝仅支持更新已上架应用，首发在开放平台完成。审核中禁止再次提交。
线上版本不可用时不推断为 0，版本校验交由市场服务端。仅含 64 位 so 时添加 `apk64_only=true`。

## 自定义分发

在 `channels[]` 中定义 `type: "custom"`，使用配置的 `name` 作为发布目标。优先 HTTPS，
禁止本机及私网上传地址。使用最终地址，避免提交时发生重定向。

| uploadType | 配置 |
| --- | --- |
| `oss` | `endpoint`、`bucket`、`auth`。`ak` 模式提供 accessKeyId、accessKeySecret，`sts` 模式提供 stsTokenUrl、signKey |
| `http` | `uploadUrl`，可配 PUT/POST、headers、formField。无需对象名时将 objectKeyTemplate 设为空字符串 |

`objectKeyTemplate` 支持 `{appId}`、`{versionName}`、`{versionCode}`、`{fileName}`。
禁止绝对对象路径和 `..`，OSS 对象名渲染后不能为空白。上传和下载 URL 还支持 `{objectKey}`。
`downloadUrlTemplate` 必须生成非空相对路径或 HTTP/HTTPS 地址。检查占位符拼写和花括号。
`doctor` 使用示例值检查本地配置，预检使用真实 APK 信息，两者均不验证远端写权限。
