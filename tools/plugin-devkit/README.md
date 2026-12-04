# Lyrico Plugin Devkit

当前校验范围为插件协议 API1–5、Host API1–5。API5 对应歌词载荷扩展（逐词音译、TTML 元数据与 Ruby）；国际化属于 Host API4，ESM 执行格式属于 Host API5。

桌面端插件调试验证工具，用于在开发机上验证 Lyrico 搜索源插件。

## 使用方式

直接通过 Node 运行：

```bash
node tools/plugin-devkit/src/cli.js validate ./my-plugin
node tools/plugin-devkit/src/cli.js inspect ./my-plugin
node tools/plugin-devkit/src/cli.js test ./my-plugin searchSongs --keyword "晴天"
node tools/plugin-devkit/src/cli.js pack ./my-plugin
```

也可以在 `tools/plugin-devkit` 目录下链接为命令：

```bash
npm link
lyrico-plugin validate ./my-plugin
```

要求：

- Node.js 20+
- 系统可用的 `curl` 命令，用于同步模拟 Lyrico 宿主 HTTP API

## 命令

### validate

校验插件目录：

```bash
lyrico-plugin validate ./my-plugin
```

会检查：

- `manifest.json`
- 插件 ID、版本号、API 版本
- `entry`、`includeDirs`、`icon`
- `capabilities`
- `configFields`
- 插件目录大小
- 运行结果中的 `fields` 是否只使用宿主标准字段
- `internal` 是否满足数量和大小限制

API 版本按向下兼容规则校验：当前插件协议版本 5 接受 `apiVersion` 1、2、3、4、5；`Platform` 宿主 API 版本为 5，插件的 `minHostApiVersion` 不得高于 5。

`configFields` 支持 `text`、`password`、`number`、`switch`、`dropdown`、`textarea` 和只展示说明、不写入运行时配置的 `markdown` 类型。

### inspect

输出插件摘要：

```bash
lyrico-plugin inspect ./my-plugin
```

包括插件信息、能力、配置项和脚本加载顺序。

### test

ESM 插件使用 Node 的 VM 模块接口，运行时需加 `--experimental-vm-modules`：

```bash
node --experimental-vm-modules tools/plugin-devkit/src/cli.js test ./qq searchSongs --keyword "晴天"
```

ESM 使用入口具名导出和包内相对导入，不拼接 `includeDirs`。桌面工具使用 Node 引擎，不能替代 Android QuickJS 的超时、取消和微任务预算验证。

执行插件函数：

```bash
lyrico-plugin test ./my-plugin searchSongs --keyword "晴天" --page-size 5
lyrico-plugin test ./my-plugin searchCovers --keyword "晴天" --page 2
lyrico-plugin test ./my-plugin getLyrics --song ./song.json
```

插件函数必须直接返回 JavaScript 对象、数组、字符串或 `null`。不要对最终返回值调用
`JSON.stringify`：Android 宿主会统一序列化一次，Devkit 也按相同规则处理并把双重序列化
报告为错误。`JSON.stringify` 仍可用于 HTTP 请求体、日志或 `Platform.cache` 中保存对象。

支持配置文件：

```bash
lyrico-plugin test ./my-plugin searchSongs --keyword "晴天" --config ./config.json
```

`config.json` 可以是配置对象：

```json
{
  "api_key": "xxx",
  "region": "cn"
}
```

也可以是：

```json
{
  "config": {
    "api_key": "xxx",
    "region": "cn"
  }
}
```

增加 `--logs` 会实时显示 `Platform.log`；增加 `--json` 会输出完整诊断对象，其中：

- `request`：实际传给插件函数的请求
- `raw`：按 Android 宿主规则序列化后的原始返回值
- `parsed`：按插件声明的 `apiVersion` 解析后的结果
- `warnings`：可运行但可能显示不完整的问题
- `errors`：会导致宿主拒绝或丢弃结果的问题

应分别测试插件声明的每一个能力。`searchSongs` 成功只能证明歌曲接口可用，不能证明
`getLyrics` 的歌词请求、解密和返回结构也能工作。

Devkit 会按 Android 宿主的规则解析 structured 歌词。`original`、`translated` 和 `romanization` 均可使用
逐句字符串或逐词数组（包括单词数组），分别保留时间粒度；行的第 4 项可携带 `ttm:agent`、`itunes:song-part`、`divBegin`、`divEnd` 等
扩展属性。`agents`、`metadata`、`timing`、`language`、`translatedLang` 和
`romanizationLang` 也会进入解析结果。字段说明和示例见
[插件函数文档](../../../docs/plugins/plugin-functions.md)。

修改 Devkit 后可运行 `npm run test:unit` 执行单元测试。

### pack

打包插件目录：

```bash
lyrico-plugin pack ./my-plugin
```

默认输出到插件目录同级的 `dist/<plugin-id>-<versionName>.zip`。

指定输出路径：

```bash
lyrico-plugin pack ./my-plugin --out ./dist/my-plugin.zip
```

## 注意

Devkit 会尽量模拟 Lyrico 的插件运行环境，但它运行在桌面端 Node.js 中，不等同于 Android 端 QuickJS。网络、TLS、系统 UA 和少量 JavaScript 运行时行为可能存在差异。最终发布前仍建议在 Lyrico 中做一次真实导入验证。
