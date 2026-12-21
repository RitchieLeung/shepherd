export function newNotices(previous, current) {
  if (!previous) return []
  const known = new Set(previous.map((n) => n.id))
  return current.filter((n) => !n.seen && !known.has(n.id))
}
