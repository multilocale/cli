/* Copyright 2013 - 2026 Waiterio LLC */

import { escapeRegExp } from './text.js'

const CONTEXT_SEPARATOR = '\u0004'

export function pluralCategories(locale) {
  try {
    return new Intl.PluralRules(locale).resolvedOptions().pluralCategories
  } catch {
    return ['one', 'other']
  }
}

// How each preset spells the forms of a plural key in its catalogs.
const PLURAL_STYLES = { i18next: '_', rails: '.' }

const usageId = usage =>
  [usage.namespace ?? '', usage.context ?? '', usage.key].join('\u0000')

// One requirement per distinct key the code uses, with every place it is
// used. A key is guessed (`inferred`) only when no call states it outright.
export function groupUsages(usages, { strict = false } = {}) {
  const requirements = new Map()
  for (const usage of usages) {
    if (strict && usage.confidence === 'inferred') continue
    // " @" or "%@%@" has nothing to translate
    if (!/\p{L}/u.test(usage.key)) continue
    const id = usageId(usage)
    const existing = requirements.get(id)
    const location = { file: usage.file, line: usage.line }
    if (existing) {
      existing.locations.push(location)
      existing.plural ||= Boolean(usage.plural)
      existing.optional &&= Boolean(usage.optional)
      if (usage.confidence === 'static') existing.confidence = 'static'
      for (const alternative of usage.alternatives || []) {
        if (!existing.alternatives.includes(alternative)) {
          existing.alternatives.push(alternative)
        }
      }
      existing.formatPattern ??= usage.formatPattern ?? null
      existing.defaultMessage ??= usage.defaultMessage ?? null
    } else {
      requirements.set(id, {
        key: usage.key,
        namespace: usage.namespace ?? null,
        context: usage.context ?? null,
        preset: usage.preset,
        plural: Boolean(usage.plural),
        optional: Boolean(usage.optional),
        alternatives: [...(usage.alternatives || [])],
        formatPattern: usage.formatPattern ?? null,
        defaultMessage: usage.defaultMessage ?? null,
        comment: usage.comment ?? null,
        confidence: usage.confidence ?? 'static',
        locations: [location],
      })
    }
  }
  return [...requirements.values()]
}

// Per locale, the entries by key, plus (when catalogs are split by
// namespace) by key alone for usages that name no namespace.
function indexReference(reference) {
  const index = new Map()
  for (const [locale, entries] of reference.locales) {
    const bare = new Map()
    if (reference.namespaced) {
      for (const [key, entry] of entries) {
        const separator = key.indexOf(':')
        const name = separator === -1 ? key : key.slice(separator + 1)
        if (!bare.has(name)) bare.set(name, { entry, key })
      }
    }
    index.set(locale, { entries, bare })
  }
  return index
}

function find(localeIndex, requirement, key, namespaced) {
  if (!localeIndex) return null
  const contextual =
    requirement.context && requirement.preset === 'gettext'
      ? `${requirement.context}${CONTEXT_SEPARATOR}${key}`
      : key
  if (namespaced) {
    if (requirement.namespace) {
      const qualified = `${requirement.namespace}:${contextual}`
      const entry = localeIndex.entries.get(qualified)
      return entry ? { entry, key: qualified } : null
    }
    return localeIndex.bare.get(contextual) ?? null
  }
  const entry = localeIndex.entries.get(contextual)
  return entry ? { entry, key: contextual } : null
}

// The catalog entries a requirement resolves to in one locale: the key, its
// alternatives, its plural forms, or a key matching its format pattern.
function resolveInLocale(
  requirement,
  localeIndex,
  locale,
  reference,
  patternCache,
) {
  const separator = PLURAL_STYLES[requirement.preset]
  const keys = [requirement.key, ...requirement.alternatives]
  const found = []
  for (const key of keys) {
    const direct = find(localeIndex, requirement, key, reference.namespaced)
    if (direct) found.push(direct)
    if (requirement.plural && separator) {
      for (const category of ['zero', 'one', 'two', 'few', 'many', 'other']) {
        const form = find(
          localeIndex,
          requirement,
          `${key}${separator}${category}`,
          reference.namespaced,
        )
        if (form) found.push({ ...form, category })
      }
    }
    if (found.length) return found
  }
  if (requirement.formatPattern && localeIndex) {
    let regexp = patternCache.get(requirement.formatPattern)
    if (!regexp) {
      regexp = new RegExp(requirement.formatPattern, 'u')
      patternCache.set(requirement.formatPattern, regexp)
    }
    for (const [key, entry] of localeIndex.entries) {
      if (regexp.test(key)) return [{ entry, key }]
    }
  }
  return found
}

// The keys under `key.` when a usage names a group rather than a message.
function groupKeys(localeIndex, requirement, reference) {
  if (!localeIndex) return []
  const prefix =
    reference.namespaced && requirement.namespace
      ? `${requirement.namespace}:${requirement.key}.`
      : `${requirement.key}.`
  const keys = []
  for (const key of localeIndex.entries.keys()) {
    const bare =
      reference.namespaced && !requirement.namespace
        ? key.replace(/^[^:]*:/u, '')
        : key
    if (bare.startsWith(prefix)) keys.push(key)
  }
  return keys
}

const dynamicMatcher = pattern =>
  new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`, 'u')

// A preset's `implicitKeys` (`validation.*`, `date.*`) are read by the
// framework itself: never missing when the code asks for one, never unused.
const implicitMatcher = patterns => {
  if (!patterns?.length) return () => false
  const regexps = patterns.map(
    pattern =>
      new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`, 'u'),
  )
  return key => regexps.some(regexp => regexp.test(key))
}

export function analyze({
  usages,
  dynamic = [],
  reference,
  locales: onlyLocales,
  strict = false,
  unused = false,
  implicitKeys = [],
}) {
  const isImplicit = implicitMatcher(implicitKeys)
  const requirements = groupUsages(usages, { strict })
  const index = indexReference(reference)
  const defaultLocale = reference.defaultLocale
  const otherLocales = [...reference.locales.keys()]
    .filter(locale => locale !== defaultLocale)
    .filter(locale => !onlyLocales?.length || onlyLocales.includes(locale))
    .sort()
  const patternCache = new Map()
  const usedKeys = new Set()
  const missing = []
  const partial = []

  for (const requirement of requirements) {
    const inDefault = resolveInLocale(
      requirement,
      index.get(defaultLocale),
      defaultLocale,
      reference,
      patternCache,
    )
    if (!inDefault.length) {
      // `trans('editor')` returns the whole group: every key under it is used
      const group = groupKeys(index.get(defaultLocale), requirement, reference)
      if (group.length) {
        for (const key of group) usedKeys.add(key)
        continue
      }
      if (!requirement.optional && !isImplicit(requirement.key)) {
        missing.push(requirement)
      }
      continue
    }
    for (const match of inDefault) usedKeys.add(match.key)
    if (inDefault.some(match => match.entry.untranslatable)) continue
    const missingLocales = []
    const pluralGaps = {}
    for (const locale of otherLocales) {
      const matches = resolveInLocale(
        requirement,
        index.get(locale),
        locale,
        reference,
        patternCache,
      )
      if (!matches.some(match => match.entry.translated)) {
        missingLocales.push(locale)
        continue
      }
      const forms = matches
        .filter(match => match.category && match.entry.translated)
        .map(match => match.category)
      if (forms.length) {
        const required = pluralCategories(locale).filter(
          category => !forms.includes(category),
        )
        if (required.length) pluralGaps[locale] = required
      }
    }
    if (missingLocales.length || Object.keys(pluralGaps).length) {
      partial.push({ ...requirement, missingLocales, pluralGaps })
    }
  }

  const report = {
    reference: {
      source: reference.source,
      defaultLocale,
      locales: [...reference.locales.keys()].sort(),
      revision: reference.revision ?? null,
    },
    usages: usages.length,
    keys: requirements.length,
    missing,
    partial,
    dynamic,
  }

  if (unused) {
    // A pattern with no static text (`${a}${b}`) says nothing about which
    // keys it reaches, so only patterns with some text vouch for a key.
    const patterns = dynamic
      .filter(
        site => site.pattern && site.pattern.replace(/\*/gu, '').length >= 2,
      )
      .map(site => dynamicMatcher(site.pattern))
    report.unused = [...(index.get(defaultLocale)?.entries.keys() ?? [])]
      .filter(
        key =>
          !usedKeys.has(key) &&
          !isImplicit(key) &&
          !patterns.some(pattern => pattern.test(key.replace(/^[^:]*:/u, ''))),
      )
      .sort()
  }
  return report
}
