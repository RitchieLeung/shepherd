const queue = '• Queued follow-up inputs'
const pending = [
  queue,
  '  ? 1 question',
  '    shift+← to answer',
  '',
  '',
  '› Ask Codex to do anything',
  '',
  '  GPT-6 medium · Context 21% used',
  '  ← for agents · ? for shortcuts',
].join('\n')
const liveQuestion = [
  queue,
  '',
  '',
  '  需要在哪个环境验证？',
  '',
  '  › 1. 本地模拟',
  '    2. 测试环境',
  '    3. Other',
  '',
  '  enter submit   ctrl+] skip   shift+→ main prompt',
].join('\n')
const blocking = [
  '  Question 1/2 (2 unanswered)',
  '  要检查哪些文件？',
  '',
  '  › 1. 配置   只检查配置',
  '    2. 全部   检查所有文件',
  '    3. None of the above   Optionally, add details in notes (tab)',
  '',
  '  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt',
].join('\n')
export { pending, liveQuestion, blocking }

export const accessDialog = [
  '  Enable full access?',
  '  When Codex runs with full access, it can edit any file on your',
  '  computer and run commands with network, without your approval.',
  '  Exercise caution when enabling full access. This significantly',
  '  increases the risk of data loss, leaks, or unexpected behavior.',
  '',
  '',
  '› 1. Yes, continue anyway  Apply full access for this session',
  '  2. Cancel                Go back without enabling full access',
  '',
  '  enter select · esc back',
].join('\n')

export function centeredAccess(cols = 120, editor = true) {
  const offset = Math.floor((cols - 72) / 2)
  const lines = accessDialog.split('\n').map((l) => (l ? ' '.repeat(offset) + l : ''))
  if (editor)
    lines.push(
      ...Array(11).fill(''),
      '› Ask Codex to do anything',
      '',
      '  GPT-6 medium · ~/workspace · Context 0% used',
    )
  return lines.join('\n')
}
