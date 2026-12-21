import MarkdownIt from '../public/markdown-it.js'
import { createHmac, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join, sep, extname } from 'node:path'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'

const md = new MarkdownIt({ html: false, maxNesting: 32 })

// Herdr's text export includes the label of a rendered Markdown link, but
// drops the destination. Use the same Markdown parser as the conversation.
function projection(text) {
  const links = []
  let visible = ''
  for (const block of md.parse(text, {})) {
    if (!block.children) visible += block.content
    else
      for (const item of block.children) {
        if (item.type === 'link_open') links.push(item.attrGet('href'))
        else visible += item.content
      }
  }
  return { visible, links }
}
export const labelText = (text) =>
  text.includes('](') || text.includes(']:') ? projection(text).visible : text

const mime = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}
function imageType(b) {
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && b.toString('latin1', 12, 16) === 'IHDR')
    return 'image/png'
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif'
}

function eligible(root, href) {
  let path
  try {
    path = decodeURIComponent(href)
  } catch {
    return
  }
  if (!path.startsWith(root + sep) || /[\x00-\x1f\x7f\\?#]/.test(path)) return
  const parts = path.slice(root.length + 1).split(sep)
  if (parts.length < 4 || !/^\d{4}-\d\d-\d\d$/.test(parts[0]) || parts[2] !== 'outputs') return
  if (parts.some((p) => !p || p.startsWith('.')) || !mime[extname(path).toLowerCase()]) return
  return path
}

// The client can only redeem an opaque, short-lived grant. It cannot submit a
// filesystem path. No file is opened until the owner follows a link.
export function imagePreviews(root = join(homedir(), 'Documents', 'Codex'), clock = Date.now) {
  const grants = new Map()
  const key = randomBytes(32)
  function grant(messages) {
    const now = clock()
    for (const [id, item] of grants) if (item.expires <= now) grants.delete(id)
    for (const m of messages) {
      if (m.role !== 'assistant' || !m.text.includes('/outputs/')) continue
      for (const href of projection(m.text).links) {
        const path = eligible(root, href)
        if (!path) continue
        const id = createHmac('sha256', key).update(path).digest('hex').slice(0, 48)
        grants.delete(id)
        grants.set(id, { path, expires: now + 30 * 60000 })
        if (grants.size > 512) grants.delete(grants.keys().next().value)
        m.previews ??= {}
        m.previews[href] = id
      }
    }
  }
  async function read(id) {
    const item = grants.get(id)
    if (!item || item.expires <= clock()) return
    const { path } = item
    let file
    try {
      if ((await realpath(path)).normalize('NFC') !== path.normalize('NFC')) return
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const st = await file.stat()
      if (!st.isFile() || st.nlink !== 1 || st.size < 24 || st.size > 24 * 1024 * 1024) return
      const data = Buffer.alloc(st.size)
      const { bytesRead } = await file.read(data, 0, st.size, 0)
      const type = mime[extname(path).toLowerCase()]
      if (bytesRead === st.size && imageType(data) === type) return { type, data }
    } catch {
      // Expired, missing and inaccessible files share the same public response.
    } finally {
      await file?.close()
    }
  }
  return { grant, read }
}
