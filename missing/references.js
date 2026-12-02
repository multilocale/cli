/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import path from 'node:path'

import { tokenize } from './lexer.js'
import { escapeRegExp } from './text.js'

// A reference is what a project already has: for every locale, the keys it
// defines and whether each one carries a translation.
//   { source, defaultLocale, locales: Map<locale, Map<key, { value, translated }>> }

export function normalizeLocale(raw) {
  if (!raw) return raw
  const value = raw.replace(/^values-?/u, '').replace(/\.lproj$/u, '')
  const bcp = /^b\+(.+)$/u.exec(value)
  const parts = (
    bcp ? bcp[1].replace(/\+/gu, '-') : value.replace(/-r([A-Z]{2})$/u, '-$1')
  ).split(/[-_]/u)
  return parts
    .map((part, index) => {
      if (index === 0) return part.toLowerCase()
      if (part.length === 2) return part.toUpperCase()
      if (part.length === 4) {
        return part[0].toUpperCase() + part.slice(1).toLowerCase()
      }
      return part
    })
    .join('-')
}

const setEntry = (locales, locale, key, value, extra = {}) => {
  if (!locales.has(locale)) locales.set(locale, new Map())
  const translated =
    typeof value === 'string'
      ? value.trim() !== ''
      : value !== null && value !== undefined
  locales.get(locale).set(key, {
    value: typeof value === 'string' ? value : null,
    translated,
    ...extra,
  })
}

export function flatten(
  object,
  separator = '.',
  prefix = '',
  output = new Map(),
) {
  for (const [key, value] of Object.entries(object ?? {})) {
    const name = prefix ? `${prefix}${separator}${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      flatten(value, separator, name, output)
    } else if (Array.isArray(value)) {
      value.forEach((item, index) =>
        item && typeof item === 'object'
          ? flatten(item, separator, `${name}${separator}${index}`, output)
          : output.set(`${name}${separator}${index}`, String(item)),
      )
    } else {
      output.set(
        name,
        value === null || value === undefined ? '' : String(value),
      )
    }
  }
  return output
}

// ---------- file formats

function readJsonFile(content, file) {
  const json = JSON.parse(content)
  const entries = new Map()
  if (file.endsWith('.arb')) {
    for (const [key, value] of Object.entries(json)) {
      if (!key.startsWith('@') && typeof value === 'string') {
        entries.set(key, value)
      }
    }
    return { entries, locale: json['@@locale'] ?? null }
  }
  for (const [key, value] of flatten(json)) entries.set(key, value)
  return { entries, locale: null }
}

export function parseStrings(content) {
  const entries = new Map()
  const unescape = value =>
    value.replace(/\\(u[\dA-Fa-f]{4}|.)/gu, (match, escape) => {
      if (escape.length === 5) {
        return String.fromCharCode(Number.parseInt(escape.slice(1), 16))
      }
      return { n: '\n', r: '\r', t: '\t' }[escape] ?? escape
    })
  const withoutComments = content
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '')
  for (const match of withoutComments.matchAll(
    /"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)"\s*;/gu,
  )) {
    entries.set(unescape(match[1]), unescape(match[2]))
  }
  return entries
}

function readXcstrings(content, locales) {
  const catalog = JSON.parse(content)
  const sourceLanguage = normalizeLocale(catalog.sourceLanguage || 'en')
  const unitValue = localization => {
    if (localization?.stringUnit) {
      return localization.stringUnit.state === 'new'
        ? ''
        : (localization.stringUnit.value ?? '')
    }
    if (localization?.variations) {
      const units = JSON.stringify(localization.variations).match(
        /"state"\s*:\s*"(?!new)[^"]+"/gu,
      )
      return units ? '(variations)' : ''
    }
    return ''
  }
  for (const [key, entry] of Object.entries(catalog.strings ?? {})) {
    const extra = {
      untranslatable: entry.shouldTranslate === false,
      stale: entry.extractionState === 'stale',
    }
    setEntry(
      locales,
      sourceLanguage,
      key,
      unitValue(entry.localizations?.[catalog.sourceLanguage]) || key,
      extra,
    )
    for (const [locale, localization] of Object.entries(
      entry.localizations ?? {},
    )) {
      if (normalizeLocale(locale) !== sourceLanguage) {
        setEntry(
          locales,
          normalizeLocale(locale),
          key,
          unitValue(localization),
          extra,
        )
      }
    }
  }
  return sourceLanguage
}

async function readAndroidXml(content) {
  const { parseStringPromise } = await import('xml2js')
  const xml = await parseStringPromise(content, {
    explicitArray: true,
    trim: false,
  })
  const resources = xml?.resources ?? {}
  const entries = new Map()
  const untranslatable = new Set()
  const text = node => (typeof node === 'string' ? node : (node?._ ?? ''))
  for (const node of resources.string ?? []) {
    const name = node?.$?.name
    if (!name) continue
    entries.set(name, text(node))
    if (node.$.translatable === 'false') untranslatable.add(name)
  }
  for (const node of resources.plurals ?? []) {
    const name = node?.$?.name
    if (name) entries.set(name, (node.item ?? []).map(text).join(' | '))
  }
  for (const node of resources['string-array'] ?? []) {
    const name = node?.$?.name
    if (name) entries.set(name, (node.item ?? []).map(text).join(' | '))
    if (node?.$?.translatable === 'false') untranslatable.add(name)
  }
  return { entries, untranslatable }
}

export function parsePo(content) {
  const entries = new Map()
  let language = null
  const read = line =>
    JSON.parse(
      line
        .replace(/^[^"]*/u, '')
        .trim()
        .replace(/\\(?!["\\nrt])/gu, '\\\\'),
    )
  const blocks = content.split(/\r?\n\s*\r?\n/u)
  for (const block of blocks) {
    const fields = {}
    let current = null
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith('#~')) {
        current = null
        fields.obsolete = true
        continue
      }
      if (line.startsWith('#')) continue
      const field = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[\d+\])?)\s/u.exec(
        line,
      )
      if (field) {
        current = field[1]
        fields[current] = read(line)
      } else if (current && line.trim().startsWith('"')) {
        fields[current] += read(line)
      }
    }
    if (fields.obsolete || fields.msgid === undefined) continue
    const translation = fields.msgstr ?? fields['msgstr[0]'] ?? ''
    if (fields.msgid === '') {
      language =
        /^Language:\s*(.+)$/mu.exec(translation)?.[1]?.trim() ?? language
      continue
    }
    const key =
      fields.msgctxt === undefined
        ? fields.msgid
        : `${fields.msgctxt}\u0004${fields.msgid}`
    entries.set(key, translation)
  }
  return { entries, language }
}

// `return ['key' => 'value', 'nested' => ['a' => 'b']];` in a Laravel lang
// file, read with the PHP lexer.
export function parsePhpArray(content) {
  const tokens = tokenize(content, 'php')
  const start = tokens.findIndex(
    token => token.type === 'identifier' && token.value === 'return',
  )
  if (start === -1) return new Map()
  let index = start + 1
  const parseValue = () => {
    const token = tokens[index]
    if (!token) return null
    if (token.type === 'string') {
      index += 1
      let value = token.value ?? ''
      while (
        tokens[index]?.type === 'punct' &&
        tokens[index].value === '.' &&
        tokens[index + 1]?.type === 'string'
      ) {
        value += tokens[index + 1].value ?? ''
        index += 2
      }
      return value
    }
    if (
      (token.type === 'punct' && token.value === '[') ||
      (token.type === 'identifier' &&
        token.value === 'array' &&
        tokens[index + 1]?.value === '(')
    ) {
      const close = token.value === '[' ? ']' : ')'
      index += token.value === '[' ? 1 : 2
      const object = {}
      let position = 0
      while (
        tokens[index] &&
        !(tokens[index].type === 'punct' && tokens[index].value === close)
      ) {
        const keyToken = tokens[index]
        let key
        if (
          (keyToken.type === 'string' || keyToken.type === 'number') &&
          tokens[index + 1]?.value === '=>'
        ) {
          key = keyToken.type === 'string' ? keyToken.value : keyToken.value
          index += 2
        } else {
          key = String(position)
          position += 1
        }
        object[key] = parseValue()
        if (tokens[index]?.value === ',') index += 1
      }
      index += 1
      return object
    }
    // constants, function calls: skip to the next separator
    let depth = 0
    while (tokens[index]) {
      const value = tokens[index].value
      if (value === '(' || value === '[') depth += 1
      else if (value === ')' || value === ']') {
        if (depth === 0) break
        depth -= 1
      } else if (value === ',' && depth === 0) break
      index += 1
    }
    return ''
  }
  const value = parseValue()
  return value && typeof value === 'object' ? flatten(value) : new Map()
}

// A dictionary module, the shape `multilocale download --format esm|js|cjs`
// writes: `export default { … }` or `module.exports = { … }`, possibly bound
// to a name first, typed `as const`, or reformatted by a post-script. The
// module is parsed, never run, and only literal strings count.
const unwrapExpression = node => {
  let current = node
  while (
    current &&
    [
      'ParenthesizedExpression',
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
    ].includes(current.type)
  ) {
    current = current.expression
  }
  return current
}

const propertyName = node => {
  if (!node) return null
  if (node.type === 'Identifier') return node.name
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked
  }
  return null
}

function moduleValue(node, bindings, depth = 0) {
  const expression = unwrapExpression(node)
  if (!expression || depth > 8) return undefined
  switch (expression.type) {
    case 'ObjectExpression': {
      const object = {}
      for (const property of expression.properties) {
        if (property.type !== 'Property') continue
        const name = property.computed
          ? propertyName(unwrapExpression(property.key))
          : propertyName(property.key)
        const value = moduleValue(property.value, bindings, depth + 1)
        if (name !== null && value !== undefined) object[name] = value
      }
      return object
    }
    case 'Literal':
      return typeof expression.value === 'string' ? expression.value : undefined
    case 'TemplateLiteral':
      return expression.expressions.length === 0
        ? expression.quasis[0].value.cooked
        : undefined
    case 'BinaryExpression': {
      if (expression.operator !== '+') return undefined
      const left = moduleValue(expression.left, bindings, depth + 1)
      const right = moduleValue(expression.right, bindings, depth + 1)
      return typeof left === 'string' && typeof right === 'string'
        ? left + right
        : undefined
    }
    case 'Identifier':
      return bindings.has(expression.name)
        ? moduleValue(bindings.get(expression.name), bindings, depth + 1)
        : undefined
    default:
      return undefined
  }
}

const isModuleExports = node =>
  node?.type === 'MemberExpression' &&
  !node.computed &&
  node.object.type === 'Identifier' &&
  ((node.object.name === 'module' && node.property.name === 'exports') ||
    (node.object.name === 'exports' && node.property.name === 'default'))

export async function parseModuleDictionary(content, file) {
  const { loadParser } = await import('./extractJavascript.js')
  const oxc = await loadParser()
  const extension = path.extname(file)
  const { program } = oxc.parseSync(file, content, {
    lang: /^\.[cm]?ts$/u.test(extension) ? 'ts' : 'js',
    sourceType: extension === '.cjs' ? 'script' : 'module',
  })
  const bindings = new Map()
  let exported = null
  for (const statement of program.body) {
    if (statement.type === 'VariableDeclaration') {
      for (const declarator of statement.declarations) {
        if (declarator.id.type === 'Identifier' && declarator.init) {
          bindings.set(declarator.id.name, declarator.init)
        }
      }
    } else if (statement.type === 'ExportDefaultDeclaration') {
      exported = statement.declaration
    } else if (
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'AssignmentExpression' &&
      isModuleExports(statement.expression.left)
    ) {
      exported = statement.expression.right
    }
  }
  const value = moduleValue(exported, bindings)
  return value && typeof value === 'object' ? flatten(value) : new Map()
}

// ---------- discovery

// Where each ecosystem keeps its catalogs when no `paths` are configured.
const CONVENTIONS = {
  android: [/(?:^|\/)res\/(values(?:-[^/]+)?)\/[^/]+\.xml$/u],
  apple: [/\.xcstrings$/u, /(?:^|\/)([^/]+)\.lproj\/[^/]+\.strings$/u],
  flutter: [/\.arb$/u],
  gettext: [/(?:^|\/)([^/]+)\/LC_MESSAGES\/[^/]+\.po$/u],
  jekyll: [],
  laravel: [
    /(?:^|\/)lang\/([^/]+)\/[^/]+\.php$/u,
    /(?:^|\/)lang\/([^/]+)\.json$/u,
  ],
  rails: [/(?:^|\/)config\/locales\/.+\.ya?ml$/u],
}

// A `paths` entry (`messages/%lang%.json`, `locales/%lang%/%ns%.json`) as a
// matcher over repository-relative paths.
export function pathMatcher(pattern) {
  const source = escapeRegExp(pattern.replace(/^\.?\//u, ''))
    .replace(/%lang%/gu, '(?<lang>[^/]+?)')
    .replace(/%ns%/gu, '(?<ns>[^/]+?)')
    .replace(/\\\*\\\*\//gu, '(?:[^/]+/)*')
    .replace(/\\\*/gu, '[^/]*')
  return new RegExp(`(?:^|/)${source}$`, 'u')
}

const flutterLocale = (file, template) => {
  const match = /_([a-z]{2,3}(?:_[A-Za-z]{2,4})*)\.arb$/u.exec(
    path.basename(file),
  )
  return match ? normalizeLocale(match[1]) : template
}

function addEntries(
  locales,
  locale,
  namespace,
  entries,
  untranslatable = new Set(),
) {
  for (const [key, value] of entries) {
    setEntry(
      locales,
      locale,
      namespace ? `${namespace}:${key}` : key,
      value,
      untranslatable.has(key) ? { untranslatable: true } : {},
    )
  }
}

// A catalog's locale reads like one: `en`, `pt-BR`, `zh-Hant-TW`, `es-419`,
// not a file name like `notes`.
const isLocale = locale =>
  /^[a-z]{2,3}(?:-(?:[A-Z][a-z]{3}|[A-Z]{2}|\d{3}))*$/u.test(locale)

export async function loadLocalReference({
  root,
  files,
  presets,
  patterns,
  defaultLocale,
}) {
  const locales = new Map()
  let detectedDefault = null
  const namespaced = { value: false }
  const read = file => fs.readFileSync(path.join(root, file), 'utf8')
  const matchers = (patterns || []).map(pathMatcher)

  for (const file of files) {
    let matched = null
    if (matchers.length) {
      for (const matcher of matchers) {
        const match = matcher.exec(file)
        if (match) {
          matched = {
            locale: match.groups?.lang
              ? normalizeLocale(match.groups.lang)
              : null,
            namespace: match.groups?.ns ?? null,
          }
          break
        }
      }
      if (!matched) continue
    } else {
      for (const preset of presets) {
        for (const convention of CONVENTIONS[preset.name] || []) {
          const match = convention.exec(file)
          if (match) {
            matched = {
              locale: match[1] ? normalizeLocale(match[1]) : null,
              namespace: null,
              preset: preset.name,
            }
          }
        }
      }
      if (!matched) continue
    }
    if (matched.namespace) namespaced.value = true

    try {
      if (file.endsWith('.xcstrings')) {
        detectedDefault = readXcstrings(read(file), locales)
      } else if (file.endsWith('.strings')) {
        addEntries(
          locales,
          matched.locale ?? defaultLocale,
          matched.namespace,
          parseStrings(read(file)),
        )
      } else if (file.endsWith('.xml')) {
        const content = read(file)
        if (!/<(?:string|plurals|string-array)\b/u.test(content)) continue
        const { entries, untranslatable } = await readAndroidXml(content)
        const locale = /(?:^|\/)values\//u.test(file)
          ? (defaultLocale ?? 'en')
          : normalizeLocale(/(?:^|\/)(values-[^/]+)\//u.exec(file)?.[1] ?? '')
        if (/(?:^|\/)values\//u.test(file)) {
          detectedDefault = defaultLocale ?? 'en'
        }
        if (!/^[a-z]{2,3}(?:-[A-Z][a-zA-Z]{1,3})?$/u.test(locale)) continue
        addEntries(locales, locale, matched.namespace, entries, untranslatable)
      } else if (file.endsWith('.po') || file.endsWith('.pot')) {
        const { entries, language } = parsePo(read(file))
        const locale =
          matched.locale ??
          (language ? normalizeLocale(language) : defaultLocale)
        addEntries(locales, locale, matched.namespace, entries)
      } else if (/\.ya?ml$/u.test(file)) {
        const yaml = await import('js-yaml')
        const document = yaml.load(read(file)) ?? {}
        for (const [locale, tree] of Object.entries(document)) {
          addEntries(locales, normalizeLocale(locale), null, flatten(tree))
        }
      } else if (file.endsWith('.php')) {
        const namespace = path.basename(file, '.php')
        const entries = new Map(
          [...parsePhpArray(read(file))].map(([key, value]) => [
            `${namespace}.${key}`,
            value,
          ]),
        )
        addEntries(locales, matched.locale, null, entries)
      } else if (file.endsWith('.json') || file.endsWith('.arb')) {
        const { entries, locale } = readJsonFile(read(file), file)
        const resolved =
          matched.locale ??
          (locale ? normalizeLocale(locale) : flutterLocale(file, null))
        if (!resolved) continue
        addEntries(locales, resolved, matched.namespace, entries)
      } else if (/\.[cm]?[jt]s$/u.test(file) && matched.locale) {
        addEntries(
          locales,
          matched.locale,
          matched.namespace,
          await parseModuleDictionary(read(file), file),
        )
      }
    } catch (error) {
      throw new Error(`Could not read ${file}: ${error.message}`)
    }
  }
  for (const locale of [...locales.keys()]) {
    if (!isLocale(locale)) locales.delete(locale)
  }
  if (!locales.size) return null
  return {
    source: 'local',
    defaultLocale:
      defaultLocale ??
      detectedDefault ??
      (locales.has('en') ? 'en' : [...locales.keys()][0]),
    locales,
    namespaced: namespaced.value,
  }
}

// ---------- the public dictionary CDN

const hex = value =>
  Array.from(new TextEncoder().encode(value), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('')

// The CDN answers a burst of reads with 403 for a moment, and a 5xx or a
// dropped connection is worth one more try too; a 404 is an answer.
async function fetchWithRetry(fetch_, url, options, delays) {
  for (let attempt = 0; ; attempt += 1) {
    let response = null
    let failure = null
    try {
      response = await fetch_(url, options)
    } catch (error) {
      failure = error
    }
    const retryable =
      failure || [403, 429].includes(response.status) || response.status >= 500
    if (!retryable || attempt >= delays.length) {
      if (failure) throw failure
      return response
    }
    await new Promise(resolve => {
      setTimeout(resolve, delays[attempt])
    })
  }
}

// A published version never changes, so its dictionaries are kept on disk by
// version: the next check of an unchanged project downloads only the manifest.
// Older versions of the project are dropped when a newer one arrives.
function cachedDictionary(cacheDirectory, projectPath, version, language) {
  if (!cacheDirectory) return null
  const file = path.join(
    cacheDirectory,
    projectPath,
    version,
    `${hex(language)}.json`,
  )
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function cacheDictionary(
  cacheDirectory,
  projectPath,
  version,
  language,
  dictionary,
) {
  if (!cacheDirectory) return
  const directory = path.join(cacheDirectory, projectPath, version)
  try {
    fs.mkdirSync(directory, { recursive: true })
    const file = path.join(directory, `${hex(language)}.json`)
    const temporary = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temporary, JSON.stringify(dictionary))
    fs.renameSync(temporary, file)
  } catch {
    // a cache that cannot be written only costs the next run a download
  }
}

function pruneVersions(cacheDirectory, projectPath, version) {
  if (!cacheDirectory) return
  try {
    for (const entry of fs.readdirSync(
      path.join(cacheDirectory, projectPath),
    )) {
      if (entry !== version) {
        fs.rmSync(path.join(cacheDirectory, projectPath, entry), {
          recursive: true,
          force: true,
        })
      }
    }
  } catch {
    // nothing cached for this project yet
  }
}

export async function loadCdnReference({
  organizationId,
  project,
  defaultLocale = 'en',
  baseUrl = 'https://dictionaries.multilocale.com',
  fetch: fetch_ = globalThis.fetch,
  // only these locales (and the source locale) are downloaded
  locales: wanted,
  cacheDirectory = null,
  retryDelays = [500, 1500, 4000],
}) {
  const projectPath = `${hex(organizationId)}/${hex(project)}`
  const prefix = `${baseUrl}/dictionaries/${projectPath}`
  const response = await fetchWithRetry(
    fetch_,
    `${prefix}/manifest.json`,
    { headers: { Accept: 'application/json' } },
    retryDelays,
  )
  if (!response.ok) {
    throw new Error(
      `No published dictionaries for project "${project}" (HTTP ${response.status})`,
    )
  }
  const manifest = await response.json()
  if (manifest.deleted) throw new Error(`Project "${project}" was deleted`)
  const version = `v${manifest.revision}${manifest.build ? `-${manifest.build}` : ''}`
  const languages = wanted?.length
    ? manifest.languages.filter(language => {
        const locale = normalizeLocale(language)
        return locale === defaultLocale || wanted.includes(locale)
      })
    : manifest.languages
  pruneVersions(cacheDirectory, projectPath, version)
  const locales = new Map()
  await Promise.all(
    languages.map(async language => {
      let dictionary = cachedDictionary(
        cacheDirectory,
        projectPath,
        version,
        language,
      )
      if (!dictionary) {
        const answer = await fetchWithRetry(
          fetch_,
          `${prefix}/${version}/${hex(language)}.json`,
          undefined,
          retryDelays,
        )
        if (!answer.ok) {
          throw new Error(
            `Could not download the ${language} dictionary of project "${project}" (HTTP ${answer.status})`,
          )
        }
        dictionary = await answer.json()
        cacheDictionary(
          cacheDirectory,
          projectPath,
          version,
          language,
          dictionary,
        )
      }
      addEntries(
        locales,
        normalizeLocale(language),
        null,
        Object.entries(dictionary),
      )
    }),
  )
  return {
    source: 'cdn',
    defaultLocale,
    locales,
    revision: manifest.revision,
    namespaced: false,
  }
}
