# <img src="public/logo.svg" width="36" alt=""> Shepherd 牧羊人

Shepherd 是一个独立运行的本地 Web 看板，帮你同时跟进 **Codex、Antigravity 和 Claude Code**。一眼看清谁在等你确认、哪些结果还没看。没空处理的事可以暂缓，到点再提醒。

![独立服务的演示空间，显示工作简报、等待确认的问题和待核对的结果](docs/standalone.png)

## 快速开始

只需 **Node.js 24+**，无需安装依赖或配置模型密钥。

```sh
git clone https://github.com/RitchieLeung/shepherd.git
cd shepherd
npm start
```

先打开[演示空间](http://127.0.0.1:4317/shepherd/demo/)试试上图的看板，再到[本地空间](http://127.0.0.1:4317/shepherd/)创建自己的待办。数据分开保存。服务仅限本机访问，请勿直接暴露到公网。

## 接入会话和事件

- [接入 Herdr](docs/standalone.md#接入-herdr) 时，改用 `npm run start:herdr` 启动，只读同步本机和远端会话状态。
- [从脚本导入事件](docs/events.md) 时，用 `npm run --silent capture` 把问题和执行结果变成待办。
- 想在手机上继续对话，可以选装 [DSH Web 插件](docs/dsh.md)，登录后通过 Herdr [查看历史、发送消息和管理会话](docs/sessions.md)。

[本地使用指南](docs/standalone.md) · [开发与测试](docs/development.md) · [下载最新版](https://github.com/RitchieLeung/shepherd/releases/latest) · [MITNC-1.0 许可证](LICENSE)
