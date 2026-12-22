# 开发与测试

[运行看板](standalone.md)和基础测试只需要 Node.js 24+。在源码目录执行以下命令。

```sh
npm test
```

## 浏览器测试

```sh
npm ci
npx playwright install chromium
npm run test:browser
```

Playwright 使用临时数据，覆盖独立演示、设备配对与退出、Core 安装确认与取消、事件和待办、会话看板、手机布局和对话操作。运行时设置 `SCREENSHOTS` 为已有目录可保存测试截图。

安装测试使用临时目录和模拟归档，不从网络下载或安装 Herdr。升级自动安装版本时，按[官方清单](https://releases.herdr.dev/core/latest.json)核对 `src/herdr-install.js` 中的版本和四项 SHA-256，并复核 macOS 签名要求和安装参数。

## 可选集成测试

仅在开发 [DSH 插件](dsh.md)或 Herdr 适配时需要这些依赖。

| 命令 | 环境与验证范围 |
| --- | --- |
| `npm run test:host` | 需要全局安装 `@deepseek-ai/dsh`，已测试 `0.2.2-rc.1`。使用实际 Cordis、WebServer 和 Connection，在临时端口验证登录、事件、卸载、重载与受控回复。使用内存身份和模拟会话，不启动用户的 DSH profile。 |
| `npm run test:herdr` | 还需要 `herdr-core`、Codex CLI 和 Playwright Chromium。在独立的临时主目录和 `HC_SESSION` 中运行，使用本机固定响应服务，验证模型选择、命令、附件、历史、发送回执和重连。模拟 agy 终端还会验证思考强度、草稿和多图消息。 |
| `npm run test:herdr -- --remote` | 在同一台电脑上额外启动隔离的 Core，通过跨机协议验证同一流程，不接触已有会话。 |
| `npm run test:herdr -- --standalone --remote` | 在独立控制台走相同的跨机流程，包括配对、重启后旧登录失效和重新配对。无需安装 DSH。去掉 `--remote` 可仅测试本机。 |

Herdr 的两个接口使用不同协议，分别见 [Core API](https://github.com/herdrdev/herdr-core/blob/master/schema/README.md) 和 [TUI Socket API](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.5/docs/next/website/src/content/docs/socket-api.mdx)。

## 许可证

项目原创代码和文档采用 [MIT + NO CLAUDE License (MITNC-1.0)](../LICENSE)，标识符为 `LicenseRef-MITNC-1.0`。适用范围和再分发条件以许可证原文为准，另见[上游说明](https://github.com/the-shop/mitnc)。

第三方组件保留各自的许可证和版权声明，详见 [Lucide 图标](../public/icons.js) 和 [markdown-it 及其依赖](../public/markdown-it.js) 的文件头。
