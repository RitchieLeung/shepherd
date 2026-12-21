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

// Fold the server's own terminal.put references only. Never hide ordinary
// paths, incomplete lines or arbitrary prose that follows a document label.
export function displayAttachments(text) {
  if (!text.includes('附件「')) return text
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('附件「')) continue
    let joined = lines[i]
    for (let j = i; j < lines.length && j < i + 7 && joined.length <= 1200; j++) {
      const match = joined.match(
        /^((?:\[Image #\d+\] *)*)附件「([^」]{1,150})」：\/[^\n]*\/files\/[^/\s]+\/shepherd-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.[a-zA-Z0-9]{1,12}$/,
      )
      if (match) {
        lines.splice(i, j - i + 1, match[1] + '📎 ' + match[2])
        break
      }
      if (!lines[j + 1] || lines[j + 1].includes('附件「')) break
      joined += lines[j + 1].trimStart()
    }
  }
  return lines.join('\n')
}
