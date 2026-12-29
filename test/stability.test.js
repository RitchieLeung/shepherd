import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { sandbox, web } from './fixture.js'
import { createBridge } from '../src/bridge.js'
import { extractResumeId } from '../src/history.js'
import { stats, submissionKey } from '../public/model.js'
import { PROVIDER_LIST, providerByApp, providerByCoreApp } from '../public/providers.js'

test('provider registry and stats cover Codex, Antigravity and Claude Code consistently', () => {
  assert.deepEqual(PROVIDER_LIST, ['Codex', 'Antigravity', 'Claude Code'])
  assert.equal(providerByCoreApp('codex')?.app, 'Codex')
  assert.equal(providerByCoreApp('antigravity')?.app, 'Antigravity')
  assert.equal(providerByCoreApp('antigravity-cli')?.app, 'Antigravity')
  assert.equal(providerByCoreApp('claude-code')?.app, 'Claude Code')
  for (const app of PROVIDER_LIST) {
    const p = providerByApp(app)
    assert.ok(p.cliBin && p.fgNames.length && p.commands.includes('model'))
    assert.equal(submissionKey(app, 'send'), '\r')
    assert.ok(submissionKey(app, 'queue'))
    assert.ok(submissionKey(app, 'steer'))
  }
  assert.equal(stats('gpt-5.2 · Context 40% used').model, 'gpt-5.2')
  assert.equal(stats('Claude Sonnet 4 · ctx: 25%').model, 'Claude Sonnet 4')
  assert.equal(stats('gemini-2.5-pro | Context 80% remaining').model, 'gemini-2.5-pro')
  assert.equal(stats('gemini-2.5-pro | Context 80% remaining').usage, 20)
})

test('extractResumeId handles flags before and after resume without false positives', () => {
  const sid = '01a2889c-d5df-7d82-adbc-e40673a780e5'
  assert.equal(extractResumeId(['codex', 'resume', 'abc-123']), 'abc-123')
  assert.equal(extractResumeId(['codex', '--model', 'o3', 'resume', 'abc-123']), 'abc-123')
  assert.equal(extractResumeId(['codex', 'resume', 'abc-123', '--full-auto']), 'abc-123')
  assert.equal(extractResumeId(['codex', 'resume', '-C', '/work/repo', sid]), sid)
  assert.equal(extractResumeId(['codex', 'resume', '-C', '/work/repo', 'example']), 'example')
  assert.equal(extractResumeId(['codex', 'resume', '--last']), null)
  assert.equal(extractResumeId(['codex', '--help']), null)
})

test('event hub fans out one upstream subscription and deduplicates board events across tabs', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    "stty raw -echo; printf '\\033]7501;state=working:app=codex\\007'; dd bs=1 count=1 2>/dev/null; printf '\\033]7501;state=done:app=codex\\007'; cat",
  )
  await delay(250)
  const dir = join(box.dir, 'shepherd-data')
  const bridge = createBridge(box.socket, dir)
  t.after(() => bridge.close())

  const seenA = []
  const seenB = []
  const subA = await bridge.open(
    {},
    (p) => seenA.push(p.rows),
    () => {},
  )
  const subB = await bridge.open(
    {},
    (p) => seenB.push(p.rows),
    () => {},
  )
  assert.equal(seenA[0]?.length, 1)
  assert.equal(seenB[0]?.length, 1)
  assert.equal(seenA[0][0].state, 'working')

  // Close first subscriber; second must still receive live state transitions.
  subA.close()
  box.hc('keys', 't1', 'Enter')
  for (let i = 0; i < 60 && seenB.at(-1)?.[0]?.state !== 'done'; i++) await delay(40)
  assert.equal(seenB.at(-1)?.[0]?.state, 'done')
  subB.close()

  const persisted = JSON.parse(readFileSync(join(dir, 'live.json'), 'utf8'))
  const doneEvents = persisted.events.filter((e) => e.state === 'done')
  assert.equal(doneEvents.length, 1)
})

test('message pre-write refusal records receipt state as refused with structured error code across all three', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code']) {
    box.run('/bin/sh', '-c', `stty raw -echo; printf '\\033]7501;state=idle:app=${app}\\007'; cat`)
  }
  await delay(250)
  const base = await web(t, box.socket)
  const origin = new URL(base).origin
  const postJson = async (op, body) => {
    const res = await fetch(base + op, {
      method: 'POST',
      headers: { 'x-live': '1', origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) }
  }

  // Fetch initial session rows via SSE watch
  const ac = new AbortController()
  const streamRes = await fetch(base + 'stream', {
    method: 'POST',
    headers: { 'x-live': '1', origin, 'content-type': 'application/json' },
    body: '{}',
    signal: ac.signal,
  })
  const reader = streamRes.body.pipeThrough(new TextDecoderStream()).getReader()
  const { value } = await reader.read()
  ac.abort()
  const rows = JSON.parse(
    value
      .split('\n')
      .find((l) => l.startsWith('data: '))
      .slice(6),
  ).rows
  assert.equal(rows.length, 3)

  for (const [i, row] of rows.entries()) {
    const requestId = ('0000000000000000000000000000000' + (i + 1)).slice(-32)
    const sent = await postJson('action', {
      op: 'message',
      id: row.id,
      state: row.state,
      turn: row.turn + 99,
      text: 'stale turn message',
      requestId,
    })
    assert.equal(sent.status, 409)
    assert.equal(sent.body?.error, 'stale_turn')

    const receipt = await postJson('action', { op: 'receipt', requestId })
    assert.equal(receipt.status, 200)
    assert.equal(receipt.body?.state, 'refused')
    assert.equal(receipt.body?.code, 'stale_turn')
  }
})

test('history.py handles macOS symlink cwd, Codex indexed model, Antigravity invalid UTF-8 and Claude duplicate sids', () => {
  execFileSync(
    'python3',
    [
      '-I',
      '-B',
      '-c',
      String.raw`
import json, os, sqlite3, sys, tempfile, uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, "src")
import history as h

assert h.extract_resume(["codex", "--model", "o3", "resume", "sid-1", "--full-auto"]) == "sid-1"
assert h.extract_resume(["codex", "resume", "-C", "/work/repo", "01a2889c-d5df-7d82-adbc-e40673a780e5"]) == "01a2889c-d5df-7d82-adbc-e40673a780e5"
assert h.extract_resume(["codex", "resume", "--last"]) is None

with tempfile.TemporaryDirectory() as tmp:
    base = Path(tmp).resolve()
    real_dir = base / "real_proj"
    real_dir.mkdir()
    link_dir = base / "link_proj"
    link_dir.symlink_to(real_dir)

    # 1. macOS symlink cwd passes proc() check when lsof reports resolved path
    with patch.object(sys, "platform", "darwin"), patch.object(
        h.subprocess, "check_output", return_value=f"n{real_dir}\n".encode()
    ):
        pid, cwd, paths, resume = h.proc(dict(app="Codex", pid=42, cwd=str(link_dir), resume=None))
        assert pid == 42 and real_dir in paths

    # 2. Codex indexed path recovers model from tail turn_context
    h.home = base
    root = base / ".codex"
    sessions = root / "sessions"
    sessions.mkdir(parents=True)
    sid = str(uuid.uuid4())
    rollout = sessions / f"{sid}.jsonl"
    rollout.write_text(
        json.dumps({"type": "turn_context", "payload": {"model": "gpt-5.2-codex"}}) + "\n"
    )
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute("create table threads(id,cwd,rollout_path,archived,source,updated_at)")
        db.execute("insert into threads values(?,?,?,0,'cli',1)", (sid, str(real_dir), str(rollout)))
    with sqlite3.connect(root / "thread_history_1.sqlite") as idx:
        idx.execute("create table thread_history_projection_state(thread_id,next_rollout_byte_offset)")
        idx.execute("create table thread_items(thread_id,rollout_ordinal,item_type,item_json)")
        idx.execute("insert into thread_history_projection_state values(?,?)", (sid, rollout.stat().st_size))
        idx.execute(
            "insert into thread_items values(?,1,'agentMessage',?)",
            (sid, json.dumps({"type": "agentMessage", "text": "indexed reply"})),
        )
    lock_path = root / "thread-writer-locks" / f"{sid}.lock"
    with patch.object(h, "proc", return_value=(42, str(real_dir), {lock_path}, None)):
        res = h.history(dict(app="Codex", before=None, key=None))
        assert res["items"][0]["text"] == "indexed reply"
        assert res["model"] == "gpt-5.2-codex"

    # 3. Antigravity tolerates malformed UTF-8 bytes in protobuf text payload
    agy = base / ".gemini/antigravity-cli"
    (agy / "conversations").mkdir(parents=True)
    with sqlite3.connect(agy / "conversations" / f"{sid}.db") as db:
        db.execute("create table steps(idx,step_type,step_payload,status,step_format)")
        # field 1=15, field 4=3, field 20 -> field 1 = b"hi\xffok"
        db.execute("insert into steps values(0,15,?,3,0)", (b"\x08\x0f\x20\x03\xa2\x01\x07\x0a\x05hi\xffok",))
    with patch.object(h, "proc", return_value=(42, str(real_dir), {agy / "presence" / f"{sid}.lock"}, None)):
        res = h.history(dict(app="Antigravity", before=None, key=None))
        assert res["items"][0]["text"] == "hi\ufffdok"

    # 4. Claude Code disambiguates duplicate sid files across projects by cwd
    cc = base / ".claude"
    (cc / "sessions").mkdir(parents=True)
    (cc / "sessions/42.json").write_text(json.dumps(dict(sessionId=sid, pid=42, cwd=str(real_dir))))
    p1 = cc / "projects/old-copy"
    p2 = cc / "projects/current"
    p1.mkdir(parents=True)
    p2.mkdir(parents=True)
    (p1 / f"{sid}.jsonl").write_text(
        json.dumps(dict(type="assistant", sessionId=sid, cwd="/other", message=dict(role="assistant", content="wrong"))) + "\n"
    )
    (p2 / f"{sid}.jsonl").write_text(
        json.dumps(dict(type="assistant", sessionId=sid, cwd=str(real_dir), message=dict(role="assistant", content="right"))) + "\n"
    )
    with patch.object(h, "proc", return_value=(42, str(real_dir), set(), None)):
        res = h.history(dict(app="Claude Code", before=None, key=None))
        assert res["items"][0]["text"] == "right"

    # 5. Codex screen fallback matches replies containing Markdown links whose URLs TUI hides
    md_sid = str(uuid.uuid4())
    md_rollout = sessions / f"{md_sid}.jsonl"
    md_text = (
        "已全部合并到主分支：[!1047](https://gitlab.example.invalid/org/repo/-/merge_requests/1047) 修复测试基线，"
        "[!1046](https://gitlab.example.invalid/org/repo/-/merge_requests/1046) 升级诊断遥测修复，CI 全部通过。"
    )
    md_rollout.write_text(
        json.dumps(
            dict(
                type="event_msg",
                payload=dict(
                    type="item_completed",
                    item=dict(type="AgentMessage", content=[dict(type="Text", text=md_text)]),
                ),
            ),
            ensure_ascii=False,
        )
        + "\n"
    )
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute("insert into threads values(?,?,?,0,'cli',2)", (md_sid, str(real_dir), str(md_rollout)))
    rendered_screen = "已全部合并到主分支：!1047 修复测试基线，!1046 升级诊断遥测修复，CI 全部通过。"
    with patch.object(h, "proc", return_value=(42, str(real_dir), set(), None)):
        res = h.history(dict(app="Codex", screen=rendered_screen, before=None, key=None))
        assert res["items"][0]["text"] == md_text
`,
    ],
    { timeout: 12000 },
  )
})

test('chat queues older-page click during in-flight refresh, stops empty-session polling spam, rejects extensionless files', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    "stty raw -echo; printf '\\033]7501;state=done:app=codex\\007\\033[?2004hready'; cat",
  )
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)

  let historyCalls = 0
  let releaseSecond
  const secondInFlight = new Promise((resolve) => (releaseSecond = resolve))
  await p.route('**/action', async (r) => {
    const b = r.request().postDataJSON()
    if (b.op !== 'history') return r.continue()
    historyCalls++
    if (b.before) {
      return r.fulfill({
        json: {
          key: 'k1',
          before: null,
          items: [{ id: '0', role: 'user', text: '更早的消息' }],
        },
      })
    }
    if (historyCalls === 2) {
      await secondInFlight
    }
    return r.fulfill({
      json: {
        key: 'k1',
        before: 10,
        items: [{ id: '10', role: 'assistant', text: '最新消息' }],
      },
    })
  })

  await p.goto(base + 'panel')
  await p.locator('.agent').click()
  await p.locator('article', { hasText: '最新消息' }).waitFor()

  // Trigger a slow background refresh, then immediately click "load earlier" while refresh is in-flight.
  await p.locator('#refresh').click()
  await p.waitForTimeout(60)
  await p.locator('#history').click()
  releaseSecond()
  await p.locator('article', { hasText: '更早的消息' }).waitFor()

  // Extensionless file named "json" must be rejected.
  await p
    .locator('#file')
    .setInputFiles({ name: 'json', mimeType: 'application/octet-stream', buffer: Buffer.from('{}') })
  await p.locator('#notice', { hasText: '暂不支持该文件类型' }).waitFor()
  assert.equal(await p.locator('#previews button').count(), 0)
})

test('rapid back-to-back chat sends never hit stale writer race across all three providers', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code']) {
    box.run(
      '/bin/sh',
      '-c',
      `stty raw -echo; printf '\\033]7501;state=done:app=${app}\\007\\033[?2004hready'; cat`,
    )
  }
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history'
      ? r.fulfill({ json: { key: 'k', items: [{ id: '1', role: 'assistant', text: 'ok' }] } })
      : r.continue(),
  )
  await p.goto(base + 'panel')
  for (const app of PROVIDER_LIST) {
    await p.locator('.agent', { hasText: app }).click()
    await p.locator('article').waitFor()
    for (const msg of ['第一句', '第二句']) {
      await p.locator('#draft').fill(msg)
      await p.locator('#draft').press('Enter')
      await p.waitForFunction(
        () => !document.querySelector('#draft').value && !document.querySelector('#add').disabled,
      )
      assert.equal(await p.locator('#notice').innerText(), '')
    }
    await p.locator('#back').click()
  }
  assert.deepEqual(errors, [])
})

test('empty bound conversation shows clean notice and does not spam history polling', async (t) => {
  const box = sandbox(t)
  box.run('/bin/sh', '-c', "stty raw -echo; printf '\\033]7501;state=idle:app=claude-code\\007welcome'; cat")
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)
  let calls = 0
  await p.route('**/action', (r) => {
    if (r.request().postDataJSON().op !== 'history') return r.continue()
    calls++
    return r.fulfill({ json: { key: 'fresh', items: [] } })
  })
  await p.clock.install()
  await p.goto(base + 'panel')
  await p.locator('.agent').click()
  await p.locator('#empty').waitFor({ state: 'hidden' })
  await p.locator('.source', { hasText: '新对话尚无消息' }).waitFor()
  await p.clock.fastForward(4000)
  const settledCalls = calls
  await p.clock.fastForward(16000)
  assert.equal(calls, settledCalls)
})
