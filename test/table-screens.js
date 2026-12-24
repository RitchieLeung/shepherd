// Synthetic terminal rows preserve the column widths and missing separators of the CLI.
// An alt-screen Codex viewport. Only the pinned summary and the tail of
// the answer fit. Both the opening bullet and the first section are gone.
export const pinnedProse = [
  '› 本地临时存储超过 20 GiB，空间都用在哪里？',
  '  我核查了历史发布包，发现有些版本包含测试视频。',
  '',
  '   文件                    大小',
  '  ━━━━━━━━━━━━━━━━━━━━━━  ━━━━━━━',
  '   scripts/demo.mp4        62 MB',
  '  ──────────────────────  ───────',
  '   scripts/测试.mp4        49 MB',
  '  ──────────────────────  ───────',
  '   其他视频                若干',
  '',
  '  部分版本单次解压就需要 262 MiB。',
  '',
  '  ### 3. 默认缓存配置',
  '',
  '  还需要检查两个目录的上限。',
  '',
  '   缓存类型                默认上限',
  '  ━━━━━━━━━━━━━━━━━━━━━━  ━━━━━━━━━━',
  '   临时文件                10 GiB',
  '  ──────────────────────  ──────────',
  '   依赖包                  10 GiB',
  '',
  '  ### 建议',
  '',
  '  • 先核对实际占用。',
  '  • 清理旧的发布包。',
  '',
  '  缓存上限和实际占用是两个不同的数值。',
  '',
  '',
  '› Ask Codex to do anything',
  '',
  '  GPT-5 high · Context 39% used',
  '  ← for agents · ? for shortcuts',
].join('\n')

// A long Codex reply can scroll past its opening bullet while the question
// stays on the first row of the viewport.
export const pinnedTable = [
  '› 现在这几个功能可以交给大家试用了吗？',
  '   核心能力                    完成度',
  '  ━━━━━━━━━━━━━━━━━━━━━━━━━━  ━━━━━━━━━━━━━━━━━',
  '   多 Agent、多机器统一管理    ✅',
  '  ──────────────────────────  ─────────────────',
  '   工作状态、未读、待办        ✅',
  '  ──────────────────────────  ─────────────────',
  '   独立部署并远程控制          🟡 需要配置',
  '',
  '  ### 接下来的安排',
  '',
  '  • 先检查移动端的消息显示。',
  '  • 然后验证网络中断后能否继续收到回复。',
  '',
  '  试用期间请记录每次需要回到终端的原因。',
  '',
  '› Ask Codex to do anything',
  '  GPT-5 high · Context 39% used',
  '  ? for shortcuts',
].join('\n')

export const codexScreen = [
  '• Review 完成，发现两个问题。',
  '',
  '   MR             问题                                                               结论',
  '  ━━━━━━━━━━━━━  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  ━━━━━━━━━━━━━━━━━━━━━━━━━',
  '   服务端 !12     恢复标签页后，可能自动切回浏览器保存的旧账号                       🔴 已复现',
  '  ─────────────  ─────────────────────────────────────────────────────────────────  ─────────────────────────',
  '   客户端 !34     退出或换号后，已打开的遥测页面未销毁，新账号可能看到旧账号的数     🔴 代码确认，待实机验证',
  '                  据',
  '',
  '  下一步请核对这两个场景。',
].join('\n')

export const agyScreen = [
  '● 检查结果如下。',
  '',
  '   问题                 │ 诊断结论                                │ 修改建议',
  '  ──────────────────────┼─────────────────────────────────────────┼──────────────────────────────────',
  '   单素材分析卡顿（图片 │ 已确认两个原因：1. 大量事件逐条写入磁盘 │ 1. 将多个事件按批次写入，避免在',
  '   加载耗时过长）       │ 造成额外开销；2. 每次请求都要重新建立   │ 主线程中等待磁盘。2. 为每个服务',
  '                        │ 数据库连接，等待时间过长。              │ 配置连接池。',
  '                        │ 高峰时段尤为明显。                      │',
  '   视频生成缓慢         │ 依次处理多个片段，上传期间主线程等待。  │ 允许多个片段并发处理，同时限制',
  '                        │                                         │ 并发数，避免占满带宽。',
  '  ────────',
  '  修改范围见下文。',
].join('\n')

export const filePrompt = '请阅读附件「消息.txt」中的消息并回复。'
export const fileRef =
  '附件「消息.txt」：/tmp/herdr-core/default/files/t4/shepherd-01234567-89ab-4def-8123-456789abcdef.txt'
export const decoratedPrompt = [
  ' '.repeat(232) + '‹',
  '› ' + filePrompt + ' ' + fileRef,
  ...pinnedTable.split('\n').slice(4, -3),
  '• 还有一段回复。',
  '• Working (8s • esc to interrupt)',
  ...pinnedTable.split('\n').slice(-3),
].join('\n')
