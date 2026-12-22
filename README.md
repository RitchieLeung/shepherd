# <img src="public/logo.svg" width="36" alt=""> Shepherd 牧羊人

Shepherd 是一个独立运行的 Web 工作台，帮你同时跟进 **Codex、Antigravity 和 Claude Code**。一眼看清谁在等你确认、哪些结果还没看。接入 Herdr 后还能在手机上继续对话。

![独立服务的演示空间，显示工作简报、等待确认的问题和待核对的结果](docs/standalone.png)

## 快速开始

只需 **Node.js 24+**。macOS 和 Linux 可直接在源码目录启动，运行时无需安装依赖。

```sh
git clone https://github.com/RitchieLeung/shepherd.git
cd shepherd
./shepherd start
```

打开终端打印的地址，输入一次性配对码。用 `./shepherd status` 检查连接，`./shepherd pair` 添加设备，`./shepherd stop` 停止服务。

**还没有 Herdr？** 配对后在「全部 Agent」点「安装 Herdr Core」。[确认后才会下载并启动](docs/control.md#首次连接-herdr)。也可以先用待办，或用 `./shepherd start --local` 打开[演示空间](http://127.0.0.1:4317/shepherd/demo/)。

**手机远程访问**默认关闭。可自行配置 [Tailscale Serve 或 Cloudflare Tunnel](docs/control.md#手机访问)，使用自己的私网地址或域名。牧羊人不提供中继。

- [独立控制台](docs/control.md) · [查看和回复会话](docs/sessions.md)
- [本地使用指南](docs/standalone.md) · [只读同步](docs/standalone.md#接入-herdr) · [可选的 DSH 集成](docs/dsh.md)

[开发与测试](docs/development.md) · [下载最新版](https://github.com/RitchieLeung/shepherd/releases/latest) · [MITNC-1.0 许可证](LICENSE)
