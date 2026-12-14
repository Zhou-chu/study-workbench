/** The wire format for an HTML artifact attachment. Callers still own route and authentication checks. */
export function hasHtmlArtifactAttachmentMetadata({ status, hasLocation, contentDisposition }: {
  status: number
  hasLocation: boolean
  contentDisposition: string | null
}): boolean {
  if (![200, 206].includes(status) || hasLocation) return false
  const disposition = contentDisposition?.trim()
  if (!disposition || !/^attachment(?=\s*(?:;|$))/i.test(disposition)) return false
  let rest = disposition.slice('attachment'.length).trim()
  const names = new Set<string>()
  while (rest) {
    const part = /^;\s*([!#$%&'*+.^_`|~0-9a-z-]+)\s*=\s*("(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\[\x20-\x7e])*"|[!#$%&'*+.^_`|~0-9a-z-]+)\s*/i.exec(rest)
    if (!part) return false
    const name = part[1]!.toLowerCase(), value = part[2]!
    if (names.has(name)) return false
    names.add(name)
    if (name === 'filename*') {
      if (!/^utf-8''(?:[!#$&+.^_`|~0-9a-z-]|%[0-9a-f]{2})+$/i.test(value)) return false
      try { decodeURIComponent(value.slice(7)) } catch { return false }
    }
    rest = rest.slice(part[0].length)
  }
  return true
}
