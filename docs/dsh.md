# 可选集成 · DSH Web

如果已经部署了 DSH Web，可以把 Shepherd 挂到同一站点，复用登录和 owner 权限，在手机上[查看、回复和管理 Herdr 会话](sessions.md)。也可以使用[独立控制台](control.md)配对手机，或[只读同步状态](standalone.md#接入-herdr)。

## 安装插件

1. 从 [GitHub Releases](https://github.com/RitchieLeung/shepherd/releases/latest) 下载 `dsh-plugin-shepherd-<版本>.tgz`，或在源码目录执行 `npm pack`。
2. 把插件装到 DSH Web profile 能解析依赖的目录。使用 npm 的测试环境可以执行 `npm install /absolute/path/dsh-plugin-shepherd-0.9.4.tgz`，将路径和版本换成实际下载的文件。
3. 在 Web profile 的 Cordis 补丁里注册一次 `dsh-plugin-shepherd`。如已加载包内的 `cordis.patch.yml`，请修改已有条目，避免重复注册。

开发和隔离测试使用 `@deepseek-ai/dsh@0.2.2-rc.1`。插件与独立服务分开运行，不需要另外启动 `npm start`。

## 只接入 Herdr

下面的例子启用 Herdr 会话查看和回复，不采集 DSH 原生会话。只在受 owner 登录保护的宿主上使用。把两个路径改为宿主有权访问的绝对路径，Socket 指向同一用户运行的 Herdr Desktop。

```yaml
- insert:
    - id: shepherd
      name: dsh-plugin-shepherd
      config:
        database: /absolute/path/to/shepherd-dsh.sqlite
        herdrOnly: true
        herdrCoreSocket: /absolute/path/to/default.sock
        herdrSessions: true
```

重载插件，以 owner 登录 DSH，从侧栏打开「牧羊人」，或访问同一站点的 `/shepherd/`。进入「全部 Agent」，检查 Herdr 连接状态，点开在线会话核对工作区、机器和终端号。

插件使用宿主的 WebServer 和 Connection 检查 Host、Origin、登录身份与 owner 权限，不单独监听公网端口。经反向代理访问时，需转发整个 `/shepherd/` 路径并保留登录 Cookie 和正确的 Host。请勿转发独立服务的 4317 端口。

### 按需开放能力

开启会话访问时，已登录的页面刷新状态会检查运行中的 Codex 和可能在等待提问的会话。只读取终端当前画面，不读取滚动历史。问题提醒只在内存中保留会话标识和提醒状态，不保存问题正文。此检查独立于列表用量开关。

下列开关默认关闭。在同一 `config` 下按需添加，修改后重载插件。旧版 Herdr TUI 只支持状态同步。

| 配置项 | 设为 `true` 后的效果 |
| --- | --- |
| `herdrSessions` | 允许 owner 读取终端、回看历史、回复、发附件和使用支持的命令。设为 `false` 恢复只读状态同步，以下三项也随之停用。 |
| `herdrContext` | 额外读取在线会话的当前屏幕，在列表和侧栏显示上下文用量。关闭后仍可在已打开的对话中查看用量。 |
| `herdrLaunch` | 在已有在线工作区新建 Codex、Antigravity 或 Claude Code 标签页。 |
| `herdrManage` | 查询布局，允许重命名和关闭窗格。**关闭会中断正在执行的工作**，不依赖新建开关。 |

新建和管理需要同一用户运行的 Herdr Desktop 及 `~/.local/bin/herdr-app`。创建时只接受已核对的工作区、受支持的程序和标签页名称，网页不能指定任意启动参数、路径或首条指令。首次登录、目录信任和授权请在 Herdr 内完成。

## 接入 DSH 原生会话

若要同时观察 DSH 原生会话，移除 `herdrOnly: true`。仅使用 DSH 时可以直接加载包内的 [Cordis 补丁](../cordis.patch.yml)，无需 Herdr 配置。

- 插件观察当前及新加入的普通会话，采集启用后的回合、人工输入和公开文本。卸载时释放路由和监听器，不回放旧文件或补录停用期间的事件。
- 默认禁止向 DSH 原生会话发送消息。明确需要时，在宿主环境设置 `SHEPHERD_ALLOW_REPLY=1` 并重载，owner 可以接管指定在线会话、发送文字并归还。断开或归还后旧凭据失效。此开关不会开启 Herdr 回复。
- 启用 `herdrOnly` 时，原生会话采集、回复和[模型辅助](events.md#可选的模型辅助)都关闭。接管只约束 Shepherd 的发送入口，不会暂停 DSH 任务或拦截其他客户端。

## 数据与权限

`config.database` 优先于 `SHEPHERD_DSH_DB`，默认使用宿主工作目录下的 `.data/shepherd-dsh.sqlite`。为每个用户和实例指定单独、持久、私有的文件，不要和独立服务共用数据库。

启用 Herdr 会话后，owner 可以看到终端中的敏感信息。发送消息、调整权限或执行命令可能触发真实的模型调用和工具执行。请使用可信设备，并阅读[数据与发送保护](sessions.md#数据与发送保护)。
