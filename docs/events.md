# 从脚本导入事件

`capture` 从标准输入逐行读取 JSON，写入[本地空间](standalone.md)。它可以单独运行，也可以和看板同时运行。只接入你信任的事件源，避免传入密钥和不需要保存的原文。

## 导入一轮工作

在项目目录另开一个终端，运行下面的示例。若指定过 `SHEPHERD_DIR`，请与看板使用相同的目录。

```sh
npm run --silent capture <<'JSON'
{"session":"example-1","pane":"terminal-2","name":"Codex","project":"example","id":"e1","type":"start"}
{"session":"example-1","pane":"terminal-2","id":"e2","type":"stop","title":"核对测试结果","text":"已通过 24 项测试。"}
JSON
```

两行回执都应包含 `"accepted":true`。在[本地空间](http://127.0.0.1:4317/shepherd/)的「我的待办」里可以看到「核对测试结果」。用相同的会话和事件 ID 重跑，回执会显示 `"accepted":false`，不会重复添加。

## 事件格式

每行需要 `session`、`id` 和 `type`。用稳定的会话 ID 标识对话，每个事件 ID 在该会话内唯一。窗口可能复用，避免单独拿窗口号当作会话 ID。

| `type` | 用途 |
| --- | --- |
| `attached` / `detach` | 上线、重连或断开。会话断开后用 `attached` 重连。复用同一 `pane` 会让旧会话离线，保留原待办。 |
| `start` / `stop` | 记录开始与停止。连续停止合并为一项待核对记录，保留各次事件。 |
| `question` / `approval` | 提问或请求决定。必须人工确认的事项请明确用 `approval`。 |
| `waiting` | 等待外部反馈。加 `"blocked":true` 启用阻塞超时提醒。 |
| `answer` / `note` | 答复或现场记录。只有确认由人回复时才加 `"human":true`。 |

首次登记可提供 `name`、`project` 和 `pane`。其他可选字段包括 `title`、`text`、`priority`、`seq`（会话内递增整数）和 `ts`（毫秒时间戳）。过长文本会截取首尾并标明省略。重复事件和过期序号不会改变当前状态。

自建、明确审批和手动恢复的事项都需要人工确认。普通待核对项只有在明确收到人工回复、恢复执行且没有明显未答问题等风险信号时才会自动完成。

## 可选的模型辅助

默认关闭。需要时，在运行 `capture` 的环境中同时设置 `SHEPHERD_MODEL_URL`（完整的 Chat Completions 兼容地址，使用 HTTPS 或本机 HTTP）和 `SHEPHERD_MODEL`（模型名）。认证密钥通过 `SHEPHERD_MODEL_KEY` 传入，请勿写入仓库。

启用后，处理停止事件或人工答复时，可能把部分可见输出、最近的人工回答和待核对问题发给指定模型服务，可能产生费用。[DSH 原生会话](dsh.md#接入-dsh-原生会话)使用插件进程的环境配置。演示空间和 Herdr 状态同步不调用该模型。

模型只能建议提取问题或标记已答。问题需逐字匹配原文，标记已答需匹配问题和人工回复原文，置信分至少为 0.95。证据不全、过期、模型失败或文本被截断时保留人工核对。模型可能判断错误，重要决定请用审批项，误处理的记录可从「已处理」恢复。
