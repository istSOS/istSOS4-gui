/** Reserve a valid, case-insensitively unique Excel tab name in this workbook. */
export function uniqueSheetName(name: string, fallback: string, used: Set<string>) {
  const base =
    (name.trim() || fallback)
      .replace(/[\\/*?:[\]\x00-\x1f]/g, '_')
      .replace(/^'+|'+$/g, '')
      .slice(0, 31) || fallback
  let resolved = base.toLowerCase() === 'history' ? 'History_data' : base
  let index = 2
  while (used.has(resolved.toLowerCase())) {
    const suffix = `_${index++}`
    resolved = base.slice(0, 31 - suffix.length) + suffix
  }
  used.add(resolved.toLowerCase())
  return resolved
}
