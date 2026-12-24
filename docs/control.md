# 独立控制台

需要 Node.js 24+。没有 Herdr 时也能使用待办和[事件导入](events.md)。查看和回复真实终端需要同一用户运行的 Herdr Core。旧版 Herdr TUI 只能[同步状态](standalone.md#接入-herdr)。

## 后台运行

在 macOS 或 Linux 的源码目录运行下列命令。也可以用 `npm install -g /path/to/dsh-plugin-shepherd-0.9.4.tgz` 安装到自己的 Node.js 环境，之后可在任意目录运行 `shepherd`，省略 `./`。

| 命令 | 用途 |
| --- | --- |
| `./shepherd start` | 后台启动配对控制台，默认只监听本机。关闭终端后仍可用。 |
| `./shepherd status` | 查看控制台地址、Herdr 连接状态和下一步操作。 |
| `./shepherd pair` | 生成一次性配对码。 |
| `./shepherd stop` | 停止当前数据目录中由 CLI 启动的牧羊人，Herdr 和 Agent 会继续运行。 |
| `./shepherd start --local` | 仅在本机运行待办和演示，不要求配对，不连接 Herdr。 |

两种后台模式默认共用 `~/.shepherd/board.sqlite`。切换前先执行 `./shepherd stop`。若要沿用源码前台版的待办，先停止前台服务，再执行 `export SHEPHERD_DIR="$PWD/.data"`。请指定仅自己可访问的目录，各条命令使用相同目录。导入事件时也要设置同一个 `SHEPHERD_DIR`。

## 首次连接 Herdr

在已配对的独立控制台打开「全部 Agent」。没有 Herdr 时，点「安装 Herdr Core」，核对来源、版本和位置。**点「确认安装并启动」后才会下载。** 安装发生在运行牧羊人的电脑上。取消或选择「先用待办」不会下载任何安装包。

牧羊人从[官方发布站](https://releases.herdr.dev/core/0.1.23/manifest.json)下载 Herdr Core 0.1.23，校验 SHA-256，macOS 还会核对开发者签名。安装到当前用户的 `~/.local/bin/herdr-core`，macOS 的签名包存放在 `~/.local/share/herdr-core`。随后启动服务并自动连接。一次确认仅用于这次操作，失败后需要重新确认。

支持普通用户运行的 macOS 和 Linux（ARM64、x86_64），需要系统提供 tar。已有安装、指定了 Socket、只读看板、演示空间和 DSH 插件都不会提供自动安装。没有安装按钮时可按[官方说明](https://herdr.dev/core/)手动安装。

| 看到的提示 | 可以怎么做 |
| --- | --- |
| 服务未就绪 | 打开 Herdr，检查 Core 服务。仅安装 Core 时，可在同一用户的终端执行 `~/.local/bin/herdr-core server start`。 |
| 未连上指定的服务 | 核对自定义 Socket 的绝对路径和运行用户，修改配置后重启牧羊人。 |
| 已连接但没有 Agent | 在 Herdr 的终端中启动 Agent，或在项目目录运行 `~/.local/bin/herdr-core run --bg codex`。可将 `codex` 换成已安装的 `agy` 或 `claude`。普通终端里已运行的 CLI 不会自动接入。 |

检测依据是常见安装位置和 PATH，非标准安装可能无法识别。已有的服务稍后上线时会自动连接，也可以在「全部 Agent」点「重新检测」。断开时保留待办，暂停向受影响的终端发送消息。

## 在电脑上配对

1. 若有其他看板占用端口，先停止它。前台版可在原终端按 Ctrl+C。
2. 执行 `./shepherd start`。打开终端打印的地址，默认是 [本机控制台](http://127.0.0.1:4317/shepherd/)。想在前台运行可用 `npm run start:control`，macOS 也可双击源码目录中的 `打开会话控制台.command`。
3. 输入终端里的配对码，点「进入工作台」。从「全部 Agent」打开一个已知会话，核对项目、机器和终端号，再[查看历史或发送消息](sessions.md)。

**只给自己的设备配对。** 每台设备都能查看终端正文和本地待办、发送消息和附件、使用支持的命令、调整会话权限。这些操作可能触发工具执行和模型费用。仅需状态时，请使用 `npm run start:herdr`。

配对控制台不开放演示空间。前台版沿用项目下的 `.data/board.sqlite`。每个数据目录只运行一个 Shepherd 服务。可设置 `PORT`、`SHEPHERD_DIR` 和 `SHEPHERD_HERDR_CORE_SOCKET`，[配置方式与本地看板相同](standalone.md#连接不上时)。

## 添加和退出设备

- 配对码有效期 10 分钟，只能使用一次。后台版用 `./shepherd pair`，前台版另开终端用 `npm run pair`。macOS 前台版也可再次双击启动脚本。服务输出被重定向时，启动日志不显示配对码。
- 新码立即替换旧码，已登录设备不受影响。1 分钟内连续输错 5 次后需等待。请勿将配对码、Cookie 或含有这些内容的截图发给他人。
- 每个浏览器登录有效期 24 小时。点「偏好设置 → 已配对设备」可查看有效期、退出本机或退出所有设备。退出所有设备会同时撤销未用的配对码。服务重启后也需要重新配对。
- 退出后正在执行的任务会继续，网页上未发送的草稿和附件会清空。服务只将配对码的摘要和过期时间写入 SQLite，登录凭据保存在服务内存和浏览器的 HttpOnly Cookie 中。

## 手机访问

配对码只用于登录。默认地址 `127.0.0.1` 仅在运行牧羊人的电脑上可用，手机连同一 Wi-Fi 也无法直接打开。请自行准备并管理专用 HTTPS 域名、账号和网络入口。牧羊人不分配域名、不代建隧道，也不提供中继。

### 选择访问方式

没有公网 IP 时，前两种方式都可以使用。只给自己的设备用，优先选第一种。

| 方案 | 需要自己准备 | 访问范围与信任边界 |
| --- | --- | --- |
| [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) | 手机和电脑加入自己的 Tailscale 网络，启用 HTTPS，使用 Serve 显示的 `设备名.网络名.ts.net` 域名，无需另购 | 在私网内限制可访问的设备。选择 Serve，避免使用公开的 Funnel |
| [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) | 自备接入 Cloudflare 的域名、专用子域名和 `cloudflared`，发布前先配置 [Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) 只允许本人访问 | 手机可用浏览器访问。[Cloudflare 在边缘终止 HTTPS](https://developers.cloudflare.com/ssl/concepts/)，能够处理会话明文。若不接受，请选私网方案 |
| [自管反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) | 自己的域名、手机信任的证书、可达的网络和访问控制 | 适合已有私网或网关的用户 |

### 接入独立控制台

在运行牧羊人的电脑上，将所选 HTTPS 入口转发到 `http://127.0.0.1:4317`，保留原始 Host、路径和 Origin，由代理设置 `X-Forwarded-Proto: https`。不要记录请求正文或 Cookie，不要缓存页面或接口。请勿直接公开 4317 端口，也不要转发无登录校验的本地或演示模式。

仅使用 Caddy 时可参考以下配置。使用 Serve 或 Tunnel 不需要再装 Caddy。

```caddyfile
shepherd.example.com {
    reverse_proxy 127.0.0.1:4317
}
```

如果后台版已经启动，先执行 `./shepherd stop`。把示例域名换成上一步的实际域名，再启动控制台。服务重启后原设备需重新配对。

```sh
SHEPHERD_ORIGIN=https://shepherd.example.com ./shepherd start
```

手机和电脑都打开终端打印的地址（例如 `https://shepherd.example.com/shepherd/`）。每台设备用一个新码，按需执行 `./shepherd pair`。配置后直连本机端口会被拒绝。如果出现 403，请核对域名、非默认端口和代理头。`SHEPHERD_ORIGIN` 只填 HTTPS 来源，不带路径、查询或凭据。

## 按需开放能力

开启会话访问时，已登录的页面刷新状态会检查运行中的 Codex 和可能在等待提问的会话。只读取终端当前画面，不读取滚动历史。问题提醒只在内存中保留会话标识和提醒状态，不保存问题正文。此检查独立于列表用量开关。

以下开关适用于 `shepherd start` 和 `npm run start:control`，默认关闭。按需在启动命令前添加。

| 环境变量 | 开启的功能 |
| --- | --- |
| `SHEPHERD_HERDR_CONTEXT=1` | 在列表和侧栏显示用量，会额外读取在线终端当前画面。已打开的对话始终支持查看用量。 |
| `SHEPHERD_HERDR_LAUNCH=1` | 在现有工作区新建会话。 |
| `SHEPHERD_HERDR_MANAGE=1` | 重命名和删除会话。删除会关闭窗格并中断其中的进程。 |

新建和管理还需要 `~/.local/bin/herdr-app`。详见[会话操作和发送保护](sessions.md#数据与发送保护)。
