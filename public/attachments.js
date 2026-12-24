// Files travel as opaque bytes. No client-supplied paths are ever sent to Herdr.
const images = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
])
export function imageType(file) {
  if (file.name.includes('.')) {
    const type = images.get(file.name.split('.').at(-1).toLowerCase())
    if (type) return type
  }
  return ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ? file.type : undefined
}
export function documentName(name) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 150 ||
    /[\\/\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(name)
  )
    return
  const clean = name
    .normalize('NFC')
    .trim()
    .replace(/[^\p{L}\p{N} _().+-]/gu, '_')
  if (/^\.+$|\.(?:png|jpg|jpeg|webp|svg|gif|bmp|heic|tiff?|avif)$/i.test(clean)) return
  return clean
}

// Match complete terminal.put references only. Codex flattens line breaks
// to spaces in pinned prompts, including between consecutive documents.
const reference =
  /附件「([^「」\n]{1,150})」：\/[^「」\n]*\/files\/[^/\s]+\/shepherd-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.[a-zA-Z0-9]{1,12}$/
function documentAt(lines, i, first, terminal = false) {
  if (!first.includes('附件「')) return
  let joined = first
  for (let j = i; j < lines.length && j < i + 12 && joined.length <= 6000; j++) {
    const labels = []
    let match
    while (labels.length < 3 && (match = joined.match(reference))) {
      labels.unshift('📎 ' + match[1])
      joined = joined.slice(0, match.index)
      if (!joined || /^(?:\[Image #\d+\] *)+$/.test(joined)) break
      if (!joined.endsWith(' ')) return
      joined = joined.trimEnd()
    }
    if (labels.length) {
      const caption = joined && !/^(?:\[Image #\d+\] *)+$/.test(joined)
      return { end: j + 1, text: joined + (caption ? '\n' : '') + labels.join('\n') }
    }
    if (!lines[j + 1]?.trim() || lines[j + 1].includes('附件「')) break
    if (terminal && !lines[j + 1].startsWith('  ')) break
    joined += lines[j + 1].trimStart()
  }
}

// A document is appended after the caption. It gives us an end boundary
// even in old history without a receipt or a visible assistant marker.
export function attachmentRows(lines, start) {
  let end
  for (let i = start; i < lines.length; ) {
    if (i !== start && !/^  \S/.test(lines[i])) break
    const line = lines[i].slice(2)
    if (/^(?:~~~|```)/.test(line)) break
    const doc = documentAt(lines, i, line, true)
    if (doc) {
      end = doc.end
      i = end
    } else if (end) break
    else i++
  }
  return end && end - start
}

export function displayAttachments(text) {
  if (!text.includes('附件「')) return text
  const lines = text.split('\n')
  // Only fold the trailing group. A quoted path in the middle of the
  // message (for example a pasted code block) stays literal.
  let start = lines.length
  const labels = []
  for (let i = 0; i < lines.length; ) {
    const doc = documentAt(lines, i, lines[i])
    if (doc) {
      if (!labels.length) start = i
      labels.push(doc.text)
      i = doc.end
    } else {
      labels.length = 0
      i++
    }
  }
  return labels.length ? [...lines.slice(0, start), ...labels].join('\n') : text
}
