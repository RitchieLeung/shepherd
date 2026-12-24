// A deterministic Antigravity-shaped PTY in the isolated Herdr Core.
// No Google credentials or live model calls. The executable name, OSC
// reports, input framing and terminal screen travel through the real Core.
import { constants, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { agyForm, foldedCommand } from './agy-prompt.js'

export async function testAgy({ dir, cwd, hc, remote, page, base, token }) {
  const app = join(dir, 'agy')
  copyFileSync(process.execPath, app, constants.COPYFILE_FICLONE)
  const fixture = join(dir, 'agy-test.cjs')
  writeFileSync(
    fixture,
    String.raw`
 // Exercise a separate native SQLite record, never derive chat from the PTY.
 const fs=require('fs'),{DatabaseSync}=require('node:sqlite')
 const home=__dirname+'/.gemini/antigravity-cli/'
 for (const d of ['presence','conversations'])fs.mkdirSync(home+d,{recursive:true})
 const id=require('crypto').randomUUID()
 const lock=fs.openSync(home+'presence/'+id+'.lock','w')
 const db=new DatabaseSync(home+'conversations/'+id+'.db')
 db.exec('CREATE TABLE trajectory_meta(cascade_id text);CREATE TABLE steps(idx integer primary key,step_type integer,status integer,step_payload blob,step_format integer)')
 db.prepare('INSERT INTO trajectory_meta VALUES(?)').run(id)
 const add=(k,text)=>{
   const number=n=>n<128?[n]:[128+(n%128),...number(n>>7)]
   const field=(key,bytes)=>[...number(8*key+2),...number(bytes.length),...bytes]
   const blob=Buffer.from([8,k,32,3,...field(k===14?19:20,field(k===14?2:1,Buffer.from(text)))])
   db.prepare('INSERT INTO steps(step_type,status,step_payload,step_format) VALUES(?,3,?,0)').run(k,blob)
 }
 db.exec('begin')
 for(let i=1;i<=420;i++){add(14,'问题 '+i+'。');add(15,'已答复 '+i+'。')}
 db.exec('commit')
 let lastPublished
 const tty=process.stdout, input=process.stdin
 input.setRawMode(true)
 input.setEncoding('utf8')
 const report=state=>tty.write('\x1b]7501;state='+state+':app=antigravity\x1b\\')
 const rule='─'.repeat(tty.columns)
 let buffer='',draft='',round=0,pictures=0,model=0,focus=0,menu=false,compacted=false
 const options=['Gemini Neon','Gemini Carbon','Gemini Helium','Claude Sonnet 5.5']
 const levels=['low','medium','high','xhigh']
 let effort=1, receipt=''
 const marker=__dirname+'/prompt'
 let blocked=0
 let survey=false, generating=false
 let mode='Auto'
 const footer=()=> '\uee9c '+options[model].replace('Gemini ','')+' '+['Low','Med','High','XHigh'][effort]+' | '+mode+' │ work │ '+(generating?'Working':'Idle')
 require('fs').watchFile(__dirname+'/survey',{interval:60},s=>{
   if(!s.size)return
   survey=s.size
   const lines=['AGY ready '+round,''," How's the CLI experience so far? Help us improve:",
    ' [1] Good  [2] Fine  [3] Bad  [0] Skip','',footer(),'Context ██░░░░░░░░ 22% │ Usage ███████░░░ 72%']
   tty.write('\x1b[2J\x1b[H'+lines.join('\r\n'))
 })
 const form = ${agyForm}
 let question=1
 const folded = ${foldedCommand}
 let expanded=false
 const showRequest=()=>{
   if(blocked===5){
     tty.write('\x1b[2J\x1b[H'+form(question,focus).replaceAll('\n','\r\n'))
     return
   }
   if(blocked>=3){
     tty.write('\x1b[2J\x1b[H'+folded(focus,expanded).replaceAll('\n','\r\n'))
     return
   }
   const entries=['Yes, allow tool call',"Yes, and always allow tool 'example/read' in this conversation",'No, deny tool call']
   const lines=['MCP',rule,'','example/read','','Allow calling this tool?',
     ...entries.map((item,i)=>(focus===i?'> ':'  ')+(i+1)+'. '+item),'','  ↑/↓ Navigate · tab Amend','esc to cancel']
   tty.write('\x1b[2J\x1b[H'+lines.join('\r\n'))
 }
 require('fs').watchFile(marker,{interval:60},s=>{
   if(!s.size)return
   blocked=s.size
   focus=blocked===1||blocked===5?0:2
   showRequest()
   report('blocked')
 })
 const paint=()=>{
   const lines=generating?['One long and unique row of the generated reply','Second row continuing the partial reply','Newest available paragraph']:['AGY ready '+round]
   if(lines.at(-1)!==lastPublished){lastPublished=lines.at(-1);add(15,lastPublished)}
   if(receipt)lines.push('> /effort','  ⎿  '+receipt,'')
   if(compacted)lines.push('> /compact','','─'.repeat(12)+' Conversation compacted '+'─'.repeat(12),
     '  674 steps summarized · context 332.3k → ~23.5k (3.4k summary) · took 31s')
   if(pictures)lines.push('  ▸ 📎 '+pictures+' media attached'+(pictures===1?' (file, 68 B, image/png)':'')+'  (ctrl+o to expand)')
   lines.push(rule,'> '+draft.replaceAll('\n','\r\n  '),rule)
   if(draft==='/model')lines.push('> /model                Set a model, or run a single prompt on another model','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(draft==='/effort')lines.push('> /effort  Set the reasoning effort','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(draft==='/help')lines.push('> /help  Show available commands and keybindings','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(draft==='/compact')lines.push('> /compact  Compact the conversation now (summarize history to free up the context window).','','  ↑/↓ Navigate · enter Select · tab Complete')
   if(menu==='effort')lines.push('Set Effort','','  ◂      '+'●━━━━━━━━━━'.repeat(focus)+'◉'+'──────────○'.repeat(3-focus)+'      ▸',
     '        low      medium      high       xhigh','    Reasoning level'+(focus===effort?'  (current)':''),'','Keyboard: ←/→ Effort  enter Select  esc Go Back','')
   else if(menu==='help')lines.push('Help','','Keyboard: ↑/↓ Navigate  esc Go Back','')
   else if(menu)lines.push('Switch Model','','  Search:', '          ────────────────────','',...options.map((name,i)=>(i===focus?'> ':'  ')+name+(model===i?'    (current)':'')),'','  Effort  ◂     ●━━━━◉────○     ▸','Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back','')
   lines.push(footer(),compacted?'Context █░░░░░░░░░ 7%':'Context ██░░░░░░░░ 20%')
   tty.write('\x1b[2J\x1b[H'+lines.join('\r\n'))
 }
 tty.write('\x1b[?2004h')
 require('fs').watchFile(__dirname+'/viewport',{interval:60},s=>{
   if(s.size===1){
     tty.write('\x1b[2J\x1b[H'+['> Earlier question','● Earlier answer',rule,'>',rule,footer(),'Context ██░░░░░░░░ 20%'].join('\r\n'))
   } else if(s.size===2)paint()
   else if(s.size===3 && generating)tty.write('\x1b[2J\x1b[H'+['Earlier viewport','One long and unique row of the generated reply','Second row continuing the partial reply',rule,'>',rule,footer(),'Context ██░░░░░░░░ 20%'].join('\r\n'))
 })
 for(let i=1;i<=420;i++)tty.write('> 问题 '+i+'。\r\n● 已答复 '+i+'。\r\n')
 tty.write('\r\n'.repeat(tty.rows))
 paint()
 report('done')
 require('fs').watchFile(__dirname+'/generate',{interval:60},s=>{
   if(!s.size)return
   generating=true
   paint()
   report('working')
 })
 input.on('data',chunk=>{
   if(generating){
     if(chunk!=='\x03')process.exit(23)
     generating=false
     paint()
     report('idle')
     return
   }
   if(survey){
     if(chunk!=='0')process.exit(20)
     // No separate newline. A paste before the new editor appears is also an error.
     setTimeout(()=>{if(survey===3) draft='终端已有内容';survey=false;paint()},260)
     return
   }
   if(blocked){
     if(blocked===5){
       if(chunk==='\x1b[C' && question===1)question=2
       else if(chunk==='\x1b[D' && question===2)question=1
       else if(chunk==='\x1b[B' && focus===0)focus=1
       else if(chunk==='\r' && focus===1 && question===1){question=2;focus=0}
       else if(chunk==='\r' && focus===0 && question===2){
         blocked=0; report('working')
         setTimeout(()=>{paint();report('done')},800)
         return
       }else process.exit(24)
       showRequest()
       return
     }
     if(blocked===4 && chunk==='\x07' && !expanded){
       expanded=true
       showRequest()
       return
     }
     if(/^(?:\x1b\[[AB])+$/.test(chunk)){
       for(let i=2;i<chunk.length;i+=3)focus+=chunk[i]==='A'?-1:1
       showRequest()
     }else if(chunk==='\r' && focus===(blocked===1?2:blocked===3?3:0) && (blocked!==4||expanded)){
       blocked=0; report('working')
       setTimeout(()=>{paint();report('done')},800)
     }else process.exit(19)
     return
   }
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
   if(chunk==='\x1b[Z' && !draft && !pictures){mode='Plan';paint();return}
   buffer+=chunk
   let end
   while((end=buffer.indexOf('\x1b[201~'))!==-1){
     if(!buffer.startsWith('\x1b[200~'))process.exit(3)
     const paste=buffer.slice(6,end)
     if(paste.endsWith('.png')){
       if(require('fs').readFileSync(paste).length!==68)process.exit(8)
       pictures++
     }else {
       if(paste.length>1000||paste.split('\n').length>10) draft+='[Pasted text #1 +27 lines]'
       else draft+=paste.replace(/\n+$/,'')
     }
     buffer=buffer.slice(end+6)
     paint()
   }
   if(buffer==='\r'){
     buffer=''
     if(draft==='/model'){draft='';focus=model;menu=true;paint();return}
     if(draft==='/help'){draft='';menu='help';paint();return}
     if(draft==='/effort'){draft='';focus=effort;menu='effort';paint();return}
     if(draft==='/compact'&&!pictures&&!compacted){
       draft='';compacted=true;paint();return
     }
     if(round===2){
       const expected=JSON.stringify(Array.from({length:25},(_,i)=>'测试 '+i),null,2)
       if(pictures||draft!==expected)process.exit(22)
       round++;report('working')
       setTimeout(()=>{draft='';paint();report('done')},950)
       return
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
  const original = await chat.innerHTML()
  writeFileSync(join(dir, 'viewport'), 'x')
  await page.waitForFunction(() => document.getElementById('screen').textContent.includes('Earlier answer'))
  assert.equal(await chat.innerHTML(), original)
  assert.equal(await reply.inputValue(), '继续查看历史')
  writeFileSync(join(dir, 'viewport'), 'xx')
  await page.waitForFunction(() => document.getElementById('screen').textContent.includes('AGY ready 0'))
  assert.equal(await chat.innerHTML(), original)
  console.log('AGY test PTY: scrolling the terminal leaves the chat and draft alone')
  const earlier = page.getByRole('button', { name: '加载更早的消息' })
  for (const prompt of [342, 302, 262, 222, 182, 142, 102, 62, 22, 1]) {
    await earlier.click()
    await chat.getByText('问题 ' + prompt + '。', { exact: true }).waitFor()
    assert.ok(await reply.isHidden())
  }
  assert.equal(await chat.locator('.chat-user').count(), 420)
  await page.locator('#feed').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await page.locator('#historyBar').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '标为已读' }).waitFor()
  assert.equal(await reply.inputValue(), '继续查看历史')
  await reply.fill('')
  console.log('AGY test PTY: 420 turns from native pages, draft and unread preserved')
  assert.equal(await page.locator('#slash').count(), 0)
  await page.locator('#moreButton').waitFor()
  await reply.fill('保留我的草稿')
  await page.locator('#moreButton').click()
  await page.getByRole('button', { name: '会话权限', exact: true }).click()
  await page.getByRole('button', { name: '切换到下一模式' }).click()
  await page.locator('#feedback').filter({ hasText: '计划模式' }).waitFor()
  assert.equal(await reply.inputValue(), '保留我的草稿')
  await reply.fill('')
  await reply.fill('/help')
  await reply.press('Enter')
  await page.locator('[data-menu=down]').click()
  await page.locator('#dismissMenu').click()
  await reply.waitFor()
  await page.locator('#modelButton:enabled').waitFor()
  console.log('AGY test PTY: permission cycle, help navigation and close verified')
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
  await page.locator('#controlReceipt.chat-effort').filter({ hasText: '思考强度 · 高 (high)' }).waitFor()
  // Previously visible turns can remain on screen when the PTY is redrawn.
  assert.equal(await chat.locator('.chat-user').filter({ hasText: '/effort' }).count(), 0)
  await page.getByRole('button', { name: '标为已读' }).waitFor()
  assert.equal(await reply.inputValue(), '')
  console.log('AGY test PTY: effort cancel, choice, receipt and unread state passed')
  const skip = page.getByRole('button', { name: '跳过评价', exact: true })
  const askRating = async (size) => {
    writeFileSync(join(dir, 'survey'), 'x'.repeat(size))
    await skip.waitFor()
    assert.doesNotMatch(await chat.innerText(), /CLI experience|Good|Usage/)
    assert.match(await page.locator('#contextButton').innerText(), /22%/)
  }
  await askRating(1)
  await reply.fill('给评论')
  await page.locator('#reload').click()
  if (process.env.SCREENSHOTS) await page.screenshot({ path: process.env.SCREENSHOTS + '/agy-survey.png' })
  await skip.click()
  await skip.waitFor({ state: 'hidden' })
  assert.equal(await reply.inputValue(), '给评论')
  await page.locator('#sendReply:enabled').waitFor()
  await page.getByRole('button', { name: '标为已读' }).waitFor()
  await reply.fill('')
  console.log('AGY test PTY: dismissing a survey keeps the draft and unread state')
  const picture = {
    name: 'demo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  }
  for (const round of [1, 2]) {
    if (round === 2) await askRating(2)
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
    if (round === 2) await reply.press('Enter')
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
  console.log(
    'AGY test PTY: Enter skips only the verified survey and sends attachments after the editor returns',
  )
  const submit = async () => {
    const response = page.waitForResponse(
      (r) => r.url() === base + 'api/action' && r.request().postDataJSON().op === 'reply',
    )
    await reply.press('Enter')
    return await response
  }
  const long = '长消息\n'.repeat(140) + '结束'
  await reply.fill(long)
  assert.equal((await submit()).status(), 422)
  const convert = page.getByRole('button', { name: '转为文本附件' })
  await convert.waitFor()
  assert.equal(await reply.inputValue(), long)
  await convert.click()
  await page.locator('.file-chip').getByText('消息.txt').waitFor()
  await page.getByRole('button', { name: '移除文件 消息.txt' }).click()
  const latestChat = await chat.innerHTML()
  writeFileSync(join(dir, 'viewport'), 'x')
  await page.waitForFunction(() => document.getElementById('screen').textContent.includes('Earlier answer'))
  assert.equal(await chat.innerHTML(), latestChat)
  // The verified writer did not change. A viewport-only scroll must
  // preserve both the conversation and permission to submit the draft.
  assert.ok(await page.locator('#sendReply').isEnabled())
  assert.ok(await page.locator('#accept').isHidden())
  await reply.fill(
    JSON.stringify(
      Array.from({ length: 25 }, (_, i) => '测试 ' + i),
      null,
      2,
    ),
  )
  const receipt = await (await submit()).json()
  assert.ok(receipt.started, receipt.error)
  await chat.getByText('AGY ready 3', { exact: false }).first().waitFor()
  await page.getByRole('button', { name: '标为已读' }).waitFor()
  console.log('AGY test PTY: overflow stays local, 27-line JSON sent once while terminal shows history')
  await reply.fill('先不发这条消息')
  await page.locator('#contextButton').click()
  await page.getByRole('button', { name: '压缩上下文' }).click()
  await page.locator('#contextButton').filter({ hasText: '7%' }).waitFor()
  const compact = page.locator('#controlReceipt.chat-compacted')
  assert.match(await compact.innerText(), /上下文已压缩 · 31 秒/)
  assert.match(await compact.innerText(), /332.3k → 约 23.5k/)
  assert.doesNotMatch(await chat.innerText(), /\/compact|Conversation compacted|steps summarized/)
  assert.equal(await reply.inputValue(), '先不发这条消息')
  await reply.fill('')
  console.log('AGY test PTY: verified native compact editor, returned usage and retained draft')
  await page.getByRole('button', { name: '标为已读' }).click()
  await page.locator('main #agentState').filter({ hasText: '空闲' }).waitFor()
  for (const [i, decision] of ['拒绝', '允许', '拒绝', '允许'].entries()) {
    await reply.fill('保留确认前的草稿')
    writeFileSync(join(dir, 'prompt'), 'x'.repeat(i + 1))
    if (i < 2) await page.locator('#interaction').getByText('example/read').waitFor()
    else {
      const prompt = page.locator('#interaction')
      await prompt.getByText('命令已隐藏 2 行。', { exact: false }).waitFor()
      assert.equal(await prompt.locator('[data-answer="0"]').count(), 0)
      if (i === 3) {
        await prompt.getByText('展开命令').click()
        await prompt.getByText('cat "$ROOT/report.txt"', { exact: false }).waitFor()
      }
    }
    await page.locator('.linked summary').filter({ hasText: '关联待办' }).waitFor()
    assert.ok(await reply.isHidden())
    await page.getByRole('button', { name: decision === '拒绝' ? '拒绝本次' : '仅允许本次' }).click()
    const answered = page.waitForResponse(
      (r) => r.url() === base + 'api/action' && r.request().postDataJSON().op === 'interact',
    )
    await page.getByRole('button', { name: '确认' + decision }).click()
    const result = await (await answered).json()
    assert.ok(result.ok, result.error)
    await reply.waitFor()
    assert.equal(await reply.inputValue(), '保留确认前的草稿')
    await page.locator('.linked').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '标为已读' }).waitFor()
    await page.getByRole('button', { name: '标为已读' }).click()
    await page.locator('main #agentState').filter({ hasText: '空闲' }).waitFor()
  }
  console.log(
    'AGY test PTY: verified one-shot deny and allow, receipt, reminder closure and draft preservation',
  )
  const formCard = page.locator('#interaction')
  writeFileSync(join(dir, 'prompt'), 'xxxxx')
  await formCard.getByText('Antigravity 提问 · 1 / 2').waitFor()
  await formCard.getByText('下一题').click()
  await formCard.getByText('上一题').click()
  await formCard.getByText('仅准备 MR', { exact: false }).click()
  await formCard.getByText('确认本题').click()
  await formCard.getByText('Antigravity 提问 · 2 / 2').waitFor()
  await page.locator('.linked summary').filter({ hasText: '关联待办' }).waitFor()
  await formCard.getByText('只在本地验证').click()
  await formCard.getByText('确认本题').click()
  await reply.waitFor()
  assert.equal(await reply.inputValue(), '保留确认前的草稿')
  await page.locator('.linked').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '标为已读' }).click()
  await page.locator('main #agentState').filter({ hasText: '空闲' }).waitFor()
  console.log('AGY test PTY: paged questions, navigation, two answers, reminder and draft')
  await reply.fill('')
  writeFileSync(join(dir, 'generate'), 'x')
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  await stop.waitFor()
  await reply.fill('网页草稿')
  await chat.getByText('Newest available paragraph', { exact: false }).waitFor()
  const running = await chat.innerHTML()
  writeFileSync(join(dir, 'viewport'), 'xxx')
  await page.waitForFunction(() => document.getElementById('screen').textContent.includes('Earlier viewport'))
  assert.equal(await chat.innerHTML(), running)
  assert.equal(await reply.inputValue(), '网页草稿')
  writeFileSync(join(dir, 'viewport'), 'xx')
  await page.waitForFunction(() =>
    document.getElementById('screen').textContent.includes('Newest available paragraph'),
  )
  console.log('AGY test PTY: working scroll preserves newest output and draft')
  const stopped = page.waitForResponse(
    (r) => r.url() === base + 'api/action' && r.request().postDataJSON().op === 'interrupt',
  )
  await stop.click()
  const outcome = await (await stopped).json()
  assert.ok(outcome.ok, outcome.error)
  const idle = JSON.parse(await hc('wait', t.address, '--timeout', '5'))
  assert.equal(idle.status, 'idle')
  // An interrupted turn can still have output to review.
  await page.locator('main #agentState').filter({ hasText: '未读' }).waitFor()
  await page.getByRole('button', { name: '标为已读' }).click()
  await page.locator('main #agentState').filter({ hasText: '空闲' }).waitFor()
  assert.ok(await stop.isHidden())
  assert.equal(await reply.inputValue(), '网页草稿')
  await reply.fill('')
  console.log('AGY test PTY: single Ctrl+C with draft preserved')
  await askRating(3)
  await reply.fill('不能覆盖原生草稿')
  const denied = page.waitForResponse(
    (r) => r.url() === base + 'api/action' && r.request().postDataJSON().op === 'interact',
  )
  await reply.press('Enter')
  assert.ok(!(await denied).ok())
  await page.locator('#feedback').filter({ hasText: '未发送' }).waitFor()
  assert.equal(await reply.inputValue(), '不能覆盖原生草稿')
  await page.getByRole('button', { name: '终端', exact: true }).click()
  await page.locator('#screen').filter({ hasText: '> 终端已有内容' }).waitFor()
  assert.ok(await page.locator('#sendReply').isDisabled())
  console.log('AGY test PTY: a native draft behind a survey stops the reply')
  await page.getByRole('button', { name: '返回列表' }).click()
  await page.locator('main [data-stage="idle"] .agentcard').filter({ hasText: 'Antigravity' }).waitFor()
  console.log(
    'AGY test PTY: model selection, 1 then 2 images, multiline Chinese, Enter, send button, two turns passed',
  )
}
