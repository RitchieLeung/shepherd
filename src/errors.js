export class LiveError extends Error {
  constructor(code, message = code, { status = 409, stage, pasted = false, cause } = {}) {
    super(message, cause ? { cause } : undefined)
    this.name = 'LiveError'
    this.code = code
    this.status = status
    if (stage) this.stage = stage
    if (pasted) this.pasted = true
  }
}

export function fail(ok, code, message = code, opts) {
  if (!ok) throw new LiveError(code, message, opts)
}
