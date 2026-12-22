# 独立运行 Shepherd

只需要 Node.js 24 或更新版本。可以 [下载源码 ZIP](https://github.com/RitchieLeung/shepherd/releases/latest) 解压，或按 [快速开始](../README.md#快速开始) 克隆仓库。下面的命令都在项目目录运行。

## 打开看板

运行 `npm start`。macOS 也可以双击 `打开Shepherd.command`。按 Ctrl+C 停止服务，重新启动后记录仍在。

| 入口 | 用途 | 默认数据库 |
| --- | --- | --- |
| [本地空间](http://127.0.0.1:4317/shepherd/) | 从空清单开始，手动添加待办或[导入事件](events.md) | `.data/board.sqlite` |
| [演示空间](http://127.0.0.1:4317/shepherd/demo/) | 用模拟会话体验接管、回复和提醒 | `.data/demo.sqlite` |

在「偏好设置 → 切换工作空间」切换。演示空间内的回复只写入模拟会话。默认启动不会扫描终端或连接 Agent。

### 第一次可以试什么

1. 在演示空间点开「确认公共接口的兼容方案」，选择「查看会话」。前两个问题已有答复，第三个还在等你决定。
2. 点「接管会话」，输入回复并归还控制权。重要决定仍需手动处理。标记完成只会整理清单，不会向 Agent 授权。
3. 暂缓一条待办，或从「已暂缓」提前恢复。完成的记录可以在「已处理」里找回。按 ⌘K 或 Ctrl+K 搜索当前载入的事项和会话。
4. 在「偏好设置」调整提醒和免打扰时间。默认阻塞 30 分钟后提醒，每 60 分钟汇总一次。通知中心保留最近 100 条。浏览器通知需要授权并保持页面在线，休眠会延后提醒。

## 接入 Herdr

先打开 Herdr Desktop。若已运行普通版 Shepherd，在原窗口按 Ctrl+C 停止它，保留 Herdr 运行。然后执行以下命令，或在 macOS 双击 `打开Herdr看板.command`。

```sh
npm run start:herdr
```

打开[全部 Agent](http://127.0.0.1:4317/shepherd/?view=agents)。看到「Herdr 已连接」和「只读」后，就可以在同一张看板查看本机和 Herdr 已连接的远端会话。待办沿用本地空间的数据库。

- **等我介入** 包含受阻、异常或状态未知的会话。请到对应的 Herdr 终端查看原因。
- **未读** 表示发现一轮工作结束。连续完成多轮会合并提醒，可在「事件流」回看。在只读模式下，核对结果后处理会话的关联待办。
- **正在工作** 和 **空闲** 反映当前执行状态。首次发现的空闲终端不会生成待办。断线会保留未结事项，服务会自动重连。

只读模式仅订阅事件、查询终端清单和状态，不读取终端正文、不发送按键，也不主动发起 SSH 连接。要查看历史或回复，换用[独立控制台](control.md)，也可以选择 [DSH Web 集成](dsh.md)。

### 连接不上时

桌面版优先使用 `SHEPHERD_HERDR_CORE_SOCKET`，其次为 `HC_SOCKET`。未指定时按 [Herdr Core 的端点规则](https://github.com/herdrdev/herdr-core/blob/master/docs/security.md#state-and-endpoints)使用当前 `HC_SESSION`（默认 `default`）和 `XDG_RUNTIME_DIR`、用户运行目录或状态目录。macOS 常见路径是 `$HOME/.local/state/herdr-core/default/default.sock`。若在 Core 配置文件里自定义了路径，请显式指定本机 Unix Socket 的绝对路径。旧版 Herdr TUI 使用不同协议，两者同时配置时优先连接桌面版。

```sh
# Herdr Desktop，替换为自己的路径
SHEPHERD_HERDR_CORE_SOCKET="/absolute/path/to/default.sock" npm run start:herdr

# 旧版 Herdr TUI
SHEPHERD_HERDR_SOCKET="$HOME/.config/herdr/herdr.sock" npm start
```

收到事件时会重新查询状态，此外每 5 秒检查一次。断线期间的中间回合可能无法还原，同一进程内切换对话也可能无法区分。工作区和标签页名称来自 Herdr 位置标签，只用于在线展示。远端机器名用短标识代替。

## 端口和数据

- 默认只监听 `127.0.0.1:4317`。端口被占用时可用 `PORT=4318 npm start`，然后打开终端打印的新地址。`npm start` 和 `npm run start:herdr` 没有登录校验，同机进程可能访问它，请勿将这些入口转发到公网。
- 默认写入项目下的 `.data/`。可用 `SHEPHERD_DIR` 指定私有目录。使用事件导入时，启动服务和执行 `capture` 的终端要指向同一目录。
- SQLite 保存待办、导入的可见文本和处理记录，未额外加密。请保护目录权限。备份时先停止服务和事件导入，再复制整个数据目录。
- 事件流和已处理记录每页 100 条，会话详情读取最近 100 条关联消息。每条待办保留自己的处理记录。
