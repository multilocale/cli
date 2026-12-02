/* Copyright 2013 - 2026 Waiterio LLC */

// Scores one corpus: E is what `multilocale missing` extracts, D what the
// catalog defines, U what the oracle says the code uses (D, or D minus the
// keys a tool like i18n-tasks is told to ignore). Precision is measured
// against D, recall against U, and every key of U that E misses is sorted by
// why: a literal the extractor could have read, a key behind a call the tool
// already reports as dynamic, a key the framework reads by itself, or a key
// that appears nowhere in the code.

const hasLetters = key => /\p{L}/u.test(key)
const escape = value =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, match => `\\${match}`)
const globs = patterns =>
  (patterns || []).map(
    pattern =>
      new RegExp(`^${pattern.split('*').map(escape).join('.*')}$`, 'u'),
  )

export default function compare({
  name,
  corpus,
  scanned,
  oracle,
  sourceText = '',
}) {
  const defined = new Set([...(oracle.defined ?? oracle)].filter(hasLetters))
  const used = new Set([...(oracle.used ?? oracle)].filter(hasLetters))
  const implicit = globs(
    scanned.presets.flatMap(preset => preset.implicitKeys || []),
  )
  const isImplicit = key => implicit.some(pattern => pattern.test(key))
  const normalize = corpus.normalize ?? (usage => usage.key)
  const children = new Map()
  for (const key of defined) {
    const parts = key.split('.')
    for (let length = 1; length < parts.length; length += 1) {
      const group = parts.slice(0, length).join('.')
      if (!children.has(group)) children.set(group, [])
      children.get(group).push(key)
    }
  }

  const extracted = new Map()
  const covered = new Set()
  for (const usage of scanned.usages) {
    const key = normalize(usage)
    if (!hasLetters(key)) continue
    // R.array: an integer-array is no translation, so only a catalog hit counts
    if (usage.optional && !defined.has(key)) continue
    const candidates = [
      key,
      ...(usage.alternatives || []).map(alternative =>
        normalize({ ...usage, key: alternative }),
      ),
    ]
    let matched = candidates.find(candidate => defined.has(candidate)) ?? null
    if (!matched && corpus.formatAware && usage.formatPattern) {
      const pattern = new RegExp(usage.formatPattern, 'u')
      matched = [...defined].find(candidate => pattern.test(candidate)) ?? null
    }
    if (!matched && children.has(key)) {
      for (const child of children.get(key)) covered.add(child)
      matched = key
    }
    const id = matched ?? key
    const previous = extracted.get(id)
    if (
      !previous ||
      (previous.confidence === 'inferred' && usage.confidence === 'static')
    ) {
      extracted.set(id, {
        ...usage,
        group: children.has(key) && !defined.has(key),
      })
    }
  }

  const correct = key =>
    defined.has(key) || extracted.get(key)?.group || isImplicit(key)
  const found = key => extracted.has(key) || covered.has(key)
  const patterns = scanned.dynamic
    .filter(
      site => site.pattern && site.pattern.replace(/\*/gu, '').length >= 2,
    )
    .map(
      site =>
        new RegExp(`^${site.pattern.split('*').map(escape).join('.*')}$`, 'u'),
    )
  const appearsLiterally = key =>
    [`"${key}"`, `'${key}'`, `\`${key}\``].some(quoted =>
      sourceText.includes(quoted),
    )
  const misses = { literal: [], dynamic: [], implicit: [], absent: [] }
  for (const key of [...used].filter(candidate => !found(candidate))) {
    if (appearsLiterally(key)) misses.literal.push(key)
    else if (patterns.some(pattern => pattern.test(key))) {
      misses.dynamic.push(key)
    } else if (isImplicit(key)) misses.implicit.push(key)
    else misses.absent.push(key)
  }

  const metrics = keys => {
    const set = new Set(keys)
    const hit = [...used].filter(key => set.has(key) || covered.has(key)).length
    const referenced = used.size - misses.implicit.length - misses.absent.length
    return {
      extracted: keys.length,
      precision: keys.filter(correct).length / (keys.length || 1),
      recall: hit / (used.size || 1),
      recallReferenced: Math.min(1, hit / (referenced || 1)),
    }
  }
  const all = [...extracted.keys()]
  return {
    name,
    ecosystem: corpus.ecosystem,
    oracle: corpus.oracle,
    usedKeys: used.size,
    files: scanned.scanned,
    usages: scanned.usages.length,
    dynamic: scanned.dynamic.length,
    strict: metrics(
      all.filter(key => extracted.get(key).confidence === 'static'),
    ),
    withInferred: metrics(all),
    misses,
    notInCatalog: all
      .filter(key => !correct(key))
      .map(key => ({
        key,
        confidence: extracted.get(key).confidence,
        at: `${extracted.get(key).file}:${extracted.get(key).line}`,
      })),
  }
}
