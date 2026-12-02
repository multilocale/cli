/* Copyright 2013 - 2026 Waiterio LLC */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { extractJavascript, scriptBlocks } from './extractJavascript.js'
import {
  bladeSegments,
  erbSegments,
  extractAndroidXml,
  extractDjangoTemplate,
  extractLiquid,
  extractSegments,
  extractVueTemplate,
  hamlSegments,
} from './extractTemplates.js'
import { collectConstants, extractTokens } from './extractTokens.js'
import { gitEnvironment } from './gitEnvironment.js'
import globToRegExp from './glob.js'
import listSourceFiles from './listSourceFiles.js'
import {
  configurePresets,
  detectPresets,
  JAVASCRIPT_EXTENSIONS,
} from './presets.js'
import { resolveImport } from './resolveImports.js'
import { calleeSpecs, collectLocalizedCallees } from './swiftLocalized.js'

const COMPONENT_EXTENSIONS = new Set(['.astro', '.svelte', '.vue'])
// Documentation, never rendered by the app even when a template engine would
// read its extension.
const DOCUMENTS =
  /(?:^|\/)(?:AGENTS|CHANGELOG|CLAUDE|CODE_OF_CONDUCT|CONTRIBUTING|LICENSE|README|SECURITY)(?:\.[\w]+)?$/iu
// Tests and their fixtures call translators with keys no user ever reads
// (`translate('xx', 'definitely-not-a-known-key')`), in every ecosystem's place
// for them.
export const TEST_FILES = [
  '**/__mocks__/**',
  '**/__snapshots__/**',
  '**/__tests__/**',
  '**/*.spec.*',
  '**/*.stories.*',
  '**/*.test.*',
  '**/*_test.go',
  '**/*Tests/**',
  '**/androidTest/**',
  '**/e2e/**',
  '**/spec/**',
  '**/test/**',
  '**/test_*.py',
  '**/tests/**',
  '**/tests.py',
]
const SEGMENT_LANGUAGES = { blade: 'php', erb: 'ruby', haml: 'ruby' }
const CODE_LANGUAGES = new Set([
  'csharp',
  'dart',
  'go',
  'java',
  'kotlin',
  'php',
  'python',
  'ruby',
  'swift',
])

// The longest matching extension, so `.blade.php` wins over `.php`.
function presetLanguage(preset, file) {
  const matches = Object.keys(preset.files || {})
    .filter(extension => file.endsWith(extension))
    .sort((a, b) => b.length - a.length)
  return matches.length ? preset.files[matches[0]] : null
}

function repositoryRootOf(directory) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: directory,
      env: gitEnvironment(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return directory
  }
}

// Directories with a multilocale.json of their own: their phrases belong to
// that project, not to the one being scanned.
function ownerDirectories(files) {
  return files
    .filter(
      file =>
        /(?:^|\/)multilocale\.json$/u.test(file) && file !== 'multilocale.json',
    )
    .map(file => path.posix.dirname(file))
}

// In import-graph mode a file belongs to the scanned project unless a
// multilocale.json closer to it than the project's own claims it.
function ownsFile(file, root, repositoryRoot) {
  for (
    let directory = path.dirname(file);
    directory.startsWith(repositoryRoot);
    directory = path.dirname(directory)
  ) {
    if (directory === root) return true
    if (fs.existsSync(path.join(directory, 'multilocale.json'))) return false
    if (directory === repositoryRoot || directory === path.dirname(directory)) {
      return true
    }
  }
  return true
}

async function extractFile({ file, presets, read, constants }) {
  const extension = path.extname(file)
  const result = {
    usages: [],
    dynamic: [],
    errors: [],
    imports: [],
    wrappers: [],
  }
  const add = extracted => {
    result.usages.push(...extracted.usages)
    result.dynamic.push(...extracted.dynamic)
    result.errors.push(...(extracted.errors || []))
    result.imports.push(...(extracted.imports || []))
    result.wrappers.push(...(extracted.wrappers || []))
  }
  const javascriptPresets = presets.filter(
    preset => preset.engine === 'javascript',
  )
  if (
    javascriptPresets.length &&
    (JAVASCRIPT_EXTENSIONS.includes(extension) ||
      COMPONENT_EXTENSIONS.has(extension))
  ) {
    const source = read(file)
    if (COMPONENT_EXTENSIONS.has(extension)) {
      // the template sees the script's constants and property values
      const facts = { constants: new Map(), propertyStrings: new Map() }
      for (const block of scriptBlocks(source)) {
        const extracted = await extractJavascript({
          file,
          source: block.content,
          presets: javascriptPresets,
          lang: block.lang,
          lineOffset: block.lineOffset,
        })
        add(extracted)
        for (const [name, value] of extracted.facts?.constants ?? []) {
          facts.constants.set(name, value)
        }
        for (const [name, value] of extracted.facts?.propertyStrings ?? []) {
          facts.propertyStrings.set(name, value)
        }
      }
      if (extension === '.vue') {
        add(
          await extractVueTemplate({
            file,
            source,
            presets: javascriptPresets,
            facts,
          }),
        )
      }
    } else {
      add(await extractJavascript({ file, source, presets: javascriptPresets }))
    }
  }
  if (DOCUMENTS.test(file)) return result
  for (const preset of presets.filter(
    candidate => candidate.engine !== 'javascript',
  )) {
    const language = presetLanguage(preset, file)
    if (!language) continue
    if (
      language === 'android-xml' &&
      !/(?:^|\/)(?:res\/[^/]+\/[^/]+\.xml|AndroidManifest\.xml)$/u.test(file)
    ) {
      continue
    }
    if (
      language === 'django' &&
      !/(?:^|\/)(?:templates|jinja2?)\//u.test(file)
    ) {
      continue
    }
    const source = read(file)
    const segmentLanguage = SEGMENT_LANGUAGES[language]
    if (segmentLanguage) {
      const segments =
        language === 'erb'
          ? erbSegments(source)
          : language === 'haml'
            ? hamlSegments(source)
            : bladeSegments(source)
      add(
        extractSegments({
          file,
          segments,
          language: segmentLanguage,
          preset,
          constants: constants.get(segmentLanguage),
        }),
      )
    } else if (language === 'android-xml') {
      add(extractAndroidXml({ file, source, preset }))
    } else if (language === 'django') {
      add(extractDjangoTemplate({ file, source, preset }))
    } else if (language === 'liquid') {
      add(extractLiquid({ file, source, preset }))
    } else {
      add(
        extractTokens({
          file,
          source,
          language,
          preset,
          constants: constants.get(language),
        }),
      )
    }
  }
  return result
}

// The string constants each code language defines across the codebase, so a
// call through `LocalizationKey.appTitle` resolves to "APP_TITLE".
function collectProjectConstants({ files, presets, read }) {
  const constants = new Map()
  for (const preset of presets.filter(
    candidate => candidate.engine === 'tokens',
  )) {
    for (const file of files) {
      const language = presetLanguage(preset, file)
      if (!CODE_LANGUAGES.has(language)) continue
      if (!constants.has(language)) constants.set(language, new Map())
      try {
        collectConstants(read(file), language, constants.get(language))
      } catch {
        // a file the lexer cannot read contributes no constants
      }
    }
  }
  return constants
}

export default async function scan({
  root,
  presets: presetNames,
  include = [],
  exclude = [],
  entries = [],
  // only these files, absolute or relative to the root: what a pre-commit
  // hook asks about. No other file is read for keys and no import followed.
  files: only = [],
  config = null,
}) {
  const absoluteRoot = path.resolve(root)
  const defaults = config?.missing ?? {}
  const files = listSourceFiles(absoluteRoot, {
    include: include.length ? include : (defaults.include ?? []),
    exclude: [...exclude, ...(defaults.exclude ?? []), ...TEST_FILES],
  })
  const requested = presetNames?.length ? presetNames : defaults.presets
  const names = requested?.length
    ? requested
    : detectPresets(absoluteRoot, files)
  if (!names.length) {
    throw new Error(
      'No i18n library detected. Pass --preset (multilocale-react, i18next, next-intl, lingui, formatjs, vue-i18n, apple, android, flutter, gettext, rails, laravel, jekyll).',
    )
  }
  const presets = configurePresets(names, { root: absoluteRoot, files, config })
  const owned = ownerDirectories(files)
  const belongsHere = file =>
    !owned.some(
      directory => file === directory || file.startsWith(`${directory}/`),
    )
  const cache = new Map()
  const read = file => {
    const absolute = path.isAbsolute(file)
      ? file
      : path.join(absoluteRoot, file)
    if (!cache.has(absolute)) {
      cache.set(absolute, fs.readFileSync(absolute, 'utf8'))
    }
    return cache.get(absolute)
  }
  // Swift callees whose parameters are LocalizedStringKey, from every
  // declaration in the codebase
  for (const preset of presets.filter(candidate => candidate.swiftTyped)) {
    const callees = new Map()
    for (const file of files.filter(
      candidate => candidate.endsWith('.swift') && belongsHere(candidate),
    )) {
      try {
        collectLocalizedCallees(read(file), callees)
      } catch {
        // a file the lexer cannot read declares nothing
      }
    }
    preset.calls = [...(preset.calls || []), ...calleeSpecs(callees)]
  }
  const constants = collectProjectConstants({
    files: files.filter(belongsHere),
    presets,
    read,
  })

  const usages = []
  const dynamic = []
  const errors = []
  const wrappers = new Map()
  const javascriptFiles = []
  let scanned = 0
  const remember = (result, file, relabel) => {
    const absolute = path.resolve(absoluteRoot, file)
    for (const wrapper of result.wrappers) {
      const id = `${wrapper.name}#${wrapper.position}`
      if (!wrappers.has(id)) wrappers.set(id, { ...wrapper, files: new Set() })
      wrappers.get(id).files.add(absolute)
    }
    if (
      JAVASCRIPT_EXTENSIONS.includes(path.extname(file)) ||
      COMPONENT_EXTENSIONS.has(path.extname(file))
    ) {
      javascriptFiles.push({ file, relabel, imports: result.imports || [] })
    }
  }
  const graphEntries = entries.length ? entries : (defaults.entries ?? [])

  if (only.length) {
    // A file outside the root belongs to it unless a closer multilocale.json
    // claims it, as in import-graph mode; tests and excluded paths stay out
    // as they do in a whole scan.
    const repositoryRoot = repositoryRootOf(absoluteRoot)
    const listed = new Set(files)
    const excluded = [
      ...exclude,
      ...(defaults.exclude ?? []),
      ...TEST_FILES,
    ].map(globToRegExp)
    for (const candidate of new Set(only)) {
      const file = path.resolve(absoluteRoot, candidate)
      const relative = path
        .relative(absoluteRoot, file)
        .split(path.sep)
        .join('/')
      if (relative.startsWith('../')) {
        const fromRepository = path
          .relative(repositoryRoot, file)
          .split(path.sep)
          .join('/')
        if (
          !fs.existsSync(file) ||
          !ownsFile(file, absoluteRoot, repositoryRoot) ||
          excluded.some(regexp => regexp.test(fromRepository))
        ) {
          continue
        }
      } else if (!listed.has(relative) || !belongsHere(relative)) {
        continue
      }
      scanned += 1
      const result = await extractFile({ file, presets, read, constants })
      const relabel = item => ({ ...item, file: relative })
      remember(result, file, relabel)
      usages.push(...result.usages.map(relabel))
      dynamic.push(...result.dynamic.map(relabel))
      errors.push(...result.errors)
    }
  } else if (graphEntries.length) {
    // Import-graph mode: follow first-party imports from the entry files into
    // workspace packages, as far as the repository goes.
    const repositoryRoot = repositoryRootOf(absoluteRoot)
    // an entry may be a glob, for pages a router loads by convention
    const queue = graphEntries.flatMap(entry => {
      if (!/[*?{]/u.test(entry)) return [path.resolve(absoluteRoot, entry)]
      const pattern = globToRegExp(entry)
      return files
        .filter(file => pattern.test(file))
        .map(file => path.join(absoluteRoot, file))
    })
    const seen = new Set()
    while (queue.length) {
      const file = queue.pop()
      if (!file || seen.has(file) || !fs.existsSync(file)) continue
      seen.add(file)
      const result = await extractFile({ file, presets, read, constants })
      for (const specifier of result.imports) {
        queue.push(resolveImport(specifier, file, repositoryRoot))
      }
      if (!ownsFile(file, absoluteRoot, repositoryRoot)) continue
      scanned += 1
      const relative = path
        .relative(absoluteRoot, file)
        .split(path.sep)
        .join('/')
      const relabel = item => ({ ...item, file: relative })
      remember(result, file, relabel)
      usages.push(...result.usages.map(relabel))
      dynamic.push(...result.dynamic.map(relabel))
      errors.push(...result.errors)
    }
  } else {
    for (const file of files) {
      if (!belongsHere(file)) continue
      const result = await extractFile({ file, presets, read, constants })
      remember(result, file, item => item)
      if (result.usages.length || result.dynamic.length) scanned += 1
      usages.push(...result.usages)
      dynamic.push(...result.dynamic)
      errors.push(...result.errors)
    }
  }
  // Second pass: a function that hands its own parameter to the translator
  // (`toastError(message) { toast(this.$t(message)) }`) translates whatever
  // it is called with, so a literal passed to it is a key too.
  const candidates = [...wrappers.values()].filter(
    wrapper => wrapper.name.length >= 3,
  )
  const wrapperRepositoryRoot = repositoryRootOf(absoluteRoot)
  for (const preset of presets.filter(
    candidate => candidate.engine === 'javascript',
  )) {
    const own = candidates.filter(wrapper => wrapper.preset === preset.name)
    if (!own.length) continue
    for (const { file, relabel, imports } of javascriptFiles) {
      const source = read(file)
      // A function wrapper is a translator where it can be the same function:
      // in the file that defines it and in files importing from there, so an
      // unrelated local `format` is not one. A method (`this.$root.toastError`)
      // reaches components without an import.
      const absolute = path.resolve(absoluteRoot, file)
      const imported = new Set(
        imports
          .map(specifier =>
            resolveImport(specifier, absolute, wrapperRepositoryRoot),
          )
          .filter(Boolean),
      )
      const applicable = own.filter(
        wrapper =>
          source.includes(`${wrapper.name}(`) &&
          (wrapper.kind === 'method' ||
            wrapper.files.has(absolute) ||
            [...wrapper.files].some(defining => imported.has(defining))),
      )
      if (!applicable.length) continue
      const wrapperPreset = {
        ...preset,
        functions: applicable.map(wrapper => ({
          callee:
            wrapper.kind === 'method'
              ? [wrapper.name, `*.${wrapper.name}`]
              : [wrapper.name],
          key: wrapper.position,
        })),
        factories: [],
        components: [],
        descriptors: null,
        lingui: false,
        methods: [],
        wrapperPass: true,
      }
      const result = await extractFile({
        file,
        presets: [wrapperPreset],
        read,
        constants,
      })
      for (const usage of result.usages) {
        usages.push(
          relabel({ ...usage, kind: 'wrapper', confidence: 'inferred' }),
        )
      }
    }
  }
  return {
    root: absoluteRoot,
    files,
    presets,
    usages,
    dynamic,
    errors,
    scanned,
  }
}
