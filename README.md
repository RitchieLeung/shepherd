# <img src="public/logo.svg" width="36" alt=""> Shepherd Live 牧羊人

在手机或电脑上管理本机和远端的 **Codex、Antigravity 和 Claude Code**。从 DSH Web 的「牧羊人 Live」查看哪些会话在等你，读历史消息、发附件，或直接处理 CLI 弹出的选项。

Live 连接你自己的 Herdr Core，复用已有会话。对话优先读取各家 CLI 的原生记录，交互菜单保留终端原文和高亮。输入会直接作用于真实终端，仅向可信的 DSH 所有者开放。

## 安装

准备好 DSH Web、Node.js 24 和运行中的 Herdr Core。读取历史消息需要会话所在机器有 Python 3。新建、重命名和关闭窗格还需要运行中的 Herdr Desktop 和 `~/.local/bin/herdr-app`。

```sh
git clone https://github.com/RitchieLeung/shepherd.git
cd shepherd
npm ci
npm pack
```

1. 在 DSH Web 的 profile 目录中，用该 profile 的包管理器安装生成的插件包，例如 `pnpm add /absolute/path/dsh-plugin-shepherd-live-0.2.15.tgz`。
2. 在 profile 的 `package.json` 中，将 `dsh-plugin-shepherd-live` 加入 `dsh.profile.bundles` 数组。包已包含 Cordis 补丁，只需注册一次。
3. 确认 DSH 可以访问 Herdr Core 的 socket。默认路径为 `~/.local/state/herdr-core/default/default.sock`，可用 `HC_SOCKET` 指定其他路径。重载 DSH Web 后，从侧栏打开「牧羊人 Live」。

## 从旧版切换

主分支已切换到 Live。旧插件 `dsh-plugin-shepherd` 和 Live 的待办、事件各自保存，切换前请备份旧数据库。确认 Live 可用后，从 DSH 的插件列表和依赖中移除旧包。需要独立启动命令和配对码的用户可继续使用[旧版代码与说明](https://github.com/RitchieLeung/shepherd/tree/23588678687f6a296631ba11bc17718f00ac6394)。

[使用指南与测试](docs/guide.md) · [MITNC-1.0 许可证](LICENSE)
