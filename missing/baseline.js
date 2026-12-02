/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import path from 'node:path'

// Gaps a project accepts on purpose, so a check fails only on new ones: a key
// that must stay unset, copy nobody has written yet. The file sits next to
// multilocale.json and is reviewed like code, and every entry says why.
export const BASELINE_FILE = 'multilocale.baseline.json'

const CATEGORIES = new Set(['missing', 'partial'])

export const findingId = item =>
  item.namespace ? `${item.namespace}:${item.key}` : item.key

const byCodePoint = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)

export function readBaseline(file) {
  if (!file || !fs.existsSync(file)) return null
  let document
  try {
    document = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`, {
      cause: error,
    })
  }
  const accepted = document?.accepted
  if (!accepted || typeof accepted !== 'object' || Array.isArray(accepted)) {
    throw new Error(
      `${file} needs an "accepted" object, from each key to its category and reason`,
    )
  }
  const entries = new Map()
  for (const [id, entry] of Object.entries(accepted)) {
    const category = entry?.category ?? 'missing'
    if (!CATEGORIES.has(category)) {
      throw new Error(
        `${file}: ${JSON.stringify(id)} has category ${JSON.stringify(category)}, not missing or partial`,
      )
    }
    entries.set(id, {
      category,
      reason: typeof entry?.reason === 'string' ? entry.reason : '',
    })
  }
  return { file, entries }
}

// A key accepted as missing stays accepted while it is only partly
// translated, which is progress; one accepted as partial is reported again
// once it goes missing altogether. `complete` says the scan read every file:
// only then is an entry nothing matched known to be stale.
export function applyBaseline(report, baseline, { complete = true } = {}) {
  if (!baseline) return report
  const accepted = { missing: [], partial: [] }
  const matched = new Set()
  const keep = (list, category) =>
    list.filter(item => {
      const id = findingId(item)
      const entry = baseline.entries.get(id)
      if (entry && (entry.category === 'missing' || category === 'partial')) {
        accepted[category].push(item)
        matched.add(id)
        return false
      }
      return true
    })
  return {
    ...report,
    missing: keep(report.missing, 'missing'),
    partial: keep(report.partial, 'partial'),
    accepted,
    stale: complete
      ? [...baseline.entries.keys()].filter(id => !matched.has(id)).sort()
      : [],
  }
}

// Every gap the report holds, accepted or new, keeping the reason an entry
// already had.
export function baselineDocument(report, previous = null) {
  const accepted = new Map()
  const add = (item, category) => {
    const id = findingId(item)
    if (accepted.get(id)?.category === 'missing') return
    accepted.set(id, {
      category,
      reason: previous?.entries.get(id)?.reason ?? '',
    })
  }
  for (const item of [...(report.accepted?.missing ?? []), ...report.missing]) {
    add(item, 'missing')
  }
  for (const item of [...(report.accepted?.partial ?? []), ...report.partial]) {
    add(item, 'partial')
  }
  return { accepted: Object.fromEntries([...accepted].sort(byCodePoint)) }
}

// Writes the report's gaps as the accepted ones, or removes the file when
// there are none left to accept.
export function writeBaseline(file, report) {
  const document = baselineDocument(report, readBaseline(file))
  const entries = Object.keys(document.accepted).length
  if (!entries) {
    if (fs.existsSync(file)) fs.rmSync(file)
    return { file, entries }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`)
  return { file, entries }
}
