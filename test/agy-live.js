// A deterministic Antigravity-shaped PTY in the isolated Herdr Core.
// No Google credentials or live model calls. The executable name, OSC
// reports, input framing and terminal screen travel through the real Core.
import { constants, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export async function testAgy({ dir, cwd, hc, remote, page, base, token }) {
  const app = join(dir, 'agy')
  copyFileSync(process.execPath, app, constants.COPYFILE_FICLONE)
  const fixture = join(dir, 'agy-test.cjs')
  writeFileSync(
    fixture,
    String.raw`
 const tty=process.stdout, input=process.stdin
 input.setRawMode(true)
 input.setEncoding('utf8')
 const report=state=>tty.write('\x1b]7501;state='+state+':app=antigravity\x1b\\')
 const rule='─'.repeat(tty.columns)
 let buffer='',draft='',round=0,pictures=0,model=0,focus=0,menu=false,compacted=false
 const options=['Gemini Neon','Gemini Carbon','Gemini Helium','Claude Sonnet 5.5']
 const levels=['low','medium','high','xhigh']
 let effort=1, receipt=''
 const paint=()=>{
   const lines=['AGY ready '+round]
   if(receipt)lines.push('> /effort','  ⎿  '+receipt,'')
   if(compacted)lines.push('> /compact','','─'.repeat(12)+' Conversation compacted '+'─'.repeat(12),
     '  674 steps summarized · context 332.3k → ~23.5k (3.4k summary) · took 31s')
   if(pictures)lines.push('  ▸ 📎 '+pictures+' media attached'+(pictures===1?' (file, 68 B, image/png)':'')+'  (ctrl+o to expand)')
   lines.push(rule,'> '+draft.replaceAll('\n','\r\n  '),rule)
   if(draft==='/model')lines.push('> /model                Set a model, or run a single prompt on another model','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(draft==='/effort')lines.push('> /effort  Set the reasoning effort','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(draft==='/compact')lines.push('> /compact  Compact the conversation now (summarize history to free up the context window).','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(menu==='effort')lines.push('Set Effort','','  ◂      '+'●━━━━━━━━━━'.repeat(focus)+'◉'+'──────────○'.repeat(3-focus)+'      ▸',
     '        low      medium      high       xhigh','    Reasoning level'+(focus===effort?'  (current)':''),'','Keyboard: ←/→ Effort  enter Select  esc Go Back','')
   else if(menu)lines.push('Switch Model','','  Search:', '          ────────────────────','',...options.map((name,i)=>(i===focus?'> ':'  ')+name+(model===i?'    (current)':'')),'','  Effort  ◂     ●━━━━◉────○     ▸','Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back','')
   lines.push('\uee9c '+options[model].replace('Gemini ','')+' '+['Low','Med','High','XHigh'][effort]+' | Auto │ work',compacted?'Context █░░░░░░░░░ 7%':'Context ██░░░░░░░░ 20%')
   tty.write('\x1b[2J\x1b[H'+lines.join('\r\n'))
 }
 tty.write('\x1b[?2004h')
 for(let i=1;i<=420;i++)tty.write('> 问题 '+i+'。\r\n● 已答复 '+i+'。\r\n')
 tty.write('\r\n'.repeat(tty.rows))
 paint()
 report('done')
 input.on('data',chunk=>{
   if(menu==='effort'){
     if(chunk==='\x1b[C')focus++
     else if(chunk==='\x1b[D')focus--
     else if(chunk==='\r'){effort=focus;menu=false;receipt='Effort set to '+levels[effort]}
     else if(chunk==='\x1b'){menu=false;receipt='Exited /effort command'}
     else process.exit(8)
     paint()
     return
   }
   if(menu){
     if(chunk==='\x1b[B')focus++
     else if(chunk==='\x1b[A')focus--
     else if(chunk==='\r'){model=focus;menu=false}
     else if(chunk==='\x1b')menu=false
     else process.exit(7)
     paint()
     return
   }
   buffer+=chunk
   const end=buffer.indexOf('\x1b[201~')
   if(end!==-1){
     if(!buffer.startsWith('\x1b[200~'))process.exit(3)
     const paste=buffer.slice(6,end)
     if(paste.endsWith('.png')){
       if(require('fs').readFileSync(paste).length!==68)process.exit(8)
       pictures++
     }else draft=paste
     buffer=buffer.slice(end+6)
     paint()
   }
   if(buffer==='\r'){
     buffer=''
     if(draft==='/model'){draft='';focus=model;menu=true;paint();return}
     if(draft==='/effort'){draft='';focus=effort;menu='effort';paint();return}
     if(draft==='/compact'&&!pictures&&!compacted){
       draft='';compacted=true;paint();return
     }
     if(model!==1 || pictures!==round+1)process.exit(9)
     if(round===1){
        const parts=draft.split('\n附件「演示.txt」：')
        if(parts.length!==2||require('fs').readFileSync(parts[1],'utf8')!=='hello')process.exit(11)
        draft=parts[0]
     }
     if(draft!==process.argv[2]+' 第'+(round+1)+'轮\n请继续')process.exit(4)
     round++
     report('working')
     setTimeout(()=>{draft='';pictures=0;paint();report('done')},950)
   }
 })
 `,
  )
  const t = JSON.parse(
    await hc(
      'run',
      '--bg',
      ...(remote ? ['--on', 'pasture'] : []),
      '--no-parent',
      '--no-notify',
      '--cwd',
      cwd,
      '--',
      app,
      fixture,
      token,
    ),
  )
  const ready = JSON.parse(await hc('wait', t.address, '--timeout', '15'))
  assert.equal(ready.status, 'done')
  await page.goto(base + '?view=agents')
  // The initial foreground can be reported before the first OSC state.
  await page
    .locator('main [data-stage="unread"] .agentcard')
    .filter({ hasText: 'Antigravity' })
    .first()
    .click()
  const chat = page.locator('#chat')
  await chat.getByText('AGY ready 0', { exact: false }).first().waitFor()
  const reply = page.locator('[name=reply]')
  await reply.fill('继续查看历史')
  const earlier = page.getByRole('button', { name: '加载更早的消息' })
  for (const prompt of [420, 180, 1]) {
    await earlier.click()
    await chat.getByText('问题 ' + prompt + '。', { exact: true }).waitFor()
    assert.ok(await reply.isHidden())
  }
  assert.equal(await chat.locator('.chat-user').count(), 420)
  await page.getByRole('button', { name: '回到最新', exact: true }).click()
  await page.getByRole('button', { name: '标为已读' }).waitFor()
  assert.equal(await reply.inputValue(), '继续查看历史')
  await reply.fill('')
  console.log('AGY test PTY: 420 turns in three reads, draft and unread preserved')
  assert.equal(await page.locator('#slash').count(), 0)
  await page.locator('#moreButton').waitFor()
  await reply.fill('/eff')
  await reply.press('Enter')
  const menu = page.locator('#modelPicker')
  await menu.getByText('选择思考强度').waitFor()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await reply.fill('/effort')
  await reply.press('Enter')
  await menu.locator('[data-choice="high"]').click()
  await page.locator('#modelButton').filter({ hasText: 'Neon High' }).waitFor()
  await chat.locator('.chat-effort').filter({ hasText: '思考强度 · 高 (high)' }).waitFor()
  // Previously visible turns can remain on screen when the PTY is redrawn.
  assert.equal(await chat.locator('.chat-user').filter({ hasText: '/effort' }).count(), 0)
  await page.getByRole('button', { name: '标为已读' }).waitFor()
  assert.equal(await reply.inputValue(), '')
  console.log('AGY test PTY: effort cancel, choice, receipt and unread state passed')
  const picture = {
    name: 'demo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  }
  for (const round of [1, 2]) {
    await page.locator('#picker').setInputFiles(Array.from({ length: round }, () => picture))
    await page
      .locator('#attachments img')
      .nth(round - 1)
      .waitFor()
    if (round === 1) {
      await reply.fill('保留我的草稿')
      await page.locator('#modelButton').click()
      await page.locator('#modelPicker').getByText('Gemini Carbon').waitFor()
      if (process.env.SCREENSHOTS)
        await page.screenshot({ path: process.env.SCREENSHOTS + '/models-agy.png' })
      await page.locator('#modelPicker').getByText('Gemini Carbon').click()
      await page.locator('#modelButton').filter({ hasText: 'Carbon' }).waitFor()
      assert.equal(await reply.inputValue(), '保留我的草稿')
      assert.equal(await page.locator('#attachments img').count(), 1)
      assert.ok(await page.locator('#sendReply').isEnabled())
    }
    if (round === 2) {
      await page
        .locator('#picker')
        .setInputFiles({ name: '演示.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
      await page.locator('.file-chip').getByText('演示.txt').waitFor()
    }
    await reply.fill(token + ' 第' + round + '轮')
    await reply.press('Shift+Enter')
    await reply.pressSequentially('请继续')
    assert.ok(await page.locator('#sendReply').isEnabled())
    const receipt = page.waitForResponse(
      (r) => r.url() === base + 'api/action' && r.request().postDataJSON().op === 'reply',
    )
    if (round === 1) await reply.press('Enter')
    else await page.locator('#sendReply').click()
    const response = await (await receipt).json()
    assert.ok(response.started, response.error)
    await chat
      .getByText('AGY ready ' + round, { exact: false })
      .first()
      .waitFor()
    assert.equal(await reply.inputValue(), '')
    await page.locator('main #agentState').filter({ hasText: '未读' }).waitFor()
    await page.getByRole('button', { name: '标为已读' }).waitFor()
  }
  await reply.fill('先不发这条消息')
  await page.locator('#contextButton').click()
  await page.getByRole('button', { name: '压缩上下文' }).click()
  await page.locator('#contextButton').filter({ hasText: '7%' }).waitFor()
  const compact = chat.locator('.chat-compacted')
  assert.match(await compact.innerText(), /上下文已压缩 · 31 秒/)
  assert.match(await compact.innerText(), /332.3k → 约 23.5k/)
  assert.doesNotMatch(await chat.innerText(), /\/compact|Conversation compacted|steps summarized/)
  assert.equal(await reply.inputValue(), '先不发这条消息')
  await reply.fill('')
  console.log('AGY test PTY: verified native compact editor, returned usage and retained draft')
  await page.getByRole('button', { name: '标为已读' }).click()
  await page.locator('main #agentState').filter({ hasText: '空闲' }).waitFor()
  await page.getByRole('button', { name: '返回列表' }).click()
  await page.locator('main [data-stage="idle"] .agentcard').filter({ hasText: 'Antigravity' }).waitFor()
  console.log(
    'AGY test PTY: model selection, 1 then 2 images, multiline Chinese, Enter, send button, two turns passed',
  )
}
