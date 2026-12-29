// Use the same normalized destinations for rendering and issuing preview grants.
export function conversationMarkdown(MarkdownIt) {
  const md = MarkdownIt({ html: false, linkify: true, breaks: true })
  md.validateLink = (url) => /^https?:\/\//i.test(url) || !!localPath(url)
  return md
}

export function localPath(url) {
  if (!url?.startsWith('/')) return
  try {
    const path = decodeURIComponent(url)
    if (!path.startsWith('//') && !/[\x00-\x1f\x7f\\]/.test(path)) return path
  } catch {
    // Invalid percent escapes are not file links.
  }
}
