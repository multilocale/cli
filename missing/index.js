/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import path from 'node:path'

import { analyze } from './analyze.js'
import { applyBaseline, BASELINE_FILE, readBaseline } from './baseline.js'
import { loadCdnReference, loadLocalReference } from './references.js'
import scan from './scan.js'

const PROJECT_ID = /^[\da-f]{24}$/u

// The multilocale.json closest to the directory, walking up: in a monorepo
// every app has its own, and the first one found under the working directory
// (what the other commands read) can belong to another app.
export function findConfig(directory) {
  for (
    let current = path.resolve(directory);
    ;
    current = path.dirname(current)
  ) {
    const file = path.join(current, 'multilocale.json')
    if (fs.existsSync(file)) {
      return {
        directory: current,
        config: JSON.parse(fs.readFileSync(file, 'utf8')),
      }
    }
    if (current === path.dirname(current)) return null
  }
}

// Where `multilocale download` writes when multilocale.json has its format or
// extension but no `paths`: the files that ship are the ones to compare with.
export function downloadPaths(config) {
  if (!config?.format && !config?.extension) return null
  if (config.format === 'swift') {
    return [`%lang%.lproj/Localizable.${config.extension ?? 'strings'}`]
  }
  const extension =
    config.extension ??
    ({ esm: 'js', js: 'js', cjs: 'js' }[config.format] || 'json')
  return [`translations/%lang%.${extension}`]
}

export async function runMissing({
  directory = '.',
  presets,
  include,
  exclude,
  entries,
  // only the keys these files use: a pre-commit hook's question
  files,
  reference: referencePatterns,
  locales,
  defaultLocale,
  strict = false,
  unused = false,
  project,
  organizationId,
  lookupProject,
  fetch,
  cacheDirectory = null,
  // the published locales to download, when not every one is needed: a key
  // nobody added is missing in the source locale alone
  publishedLocales,
  // the accepted gaps: a file, false for none, else multilocale.baseline.json
  // next to multilocale.json when there is one
  baseline,
  // the `missing` section of multilocale.json, merged over the file's own
  overrides,
} = {}) {
  const root = path.resolve(directory)
  const found = findConfig(root)
  const config = overrides
    ? { ...found?.config, missing: { ...found?.config?.missing, ...overrides } }
    : (found?.config ?? null)
  const scanned = await scan({
    root,
    presets,
    include,
    exclude,
    entries,
    files,
    config,
  })

  const baselineFile =
    baseline === false
      ? null
      : baseline
        ? path.resolve(baseline)
        : found
          ? path.join(found.directory, BASELINE_FILE)
          : null
  // multilocale.json may name its project as well as identify it, which is
  // what lets anyone read its published dictionaries without logging in
  let projectName =
    project && !PROJECT_ID.test(project)
      ? project
      : !project || project === config?.projectId
        ? (config?.projectName ?? null)
        : null
  const finish = report => ({
    project: projectName,
    presets: scanned.presets.map(preset => preset.name),
    scanned: scanned.scanned,
    errors: scanned.errors,
    baselineFile,
    ...applyBaseline(report, readBaseline(baselineFile), {
      complete: !files?.length,
    }),
  })

  // files that use no key cannot lack one, so nothing is read to compare
  if (files?.length && !scanned.usages.length && !scanned.dynamic.length) {
    return finish(
      analyze({
        usages: [],
        reference: {
          source: 'none',
          defaultLocale: defaultLocale ?? 'en',
          locales: new Map(),
        },
      }),
    )
  }

  const patterns = referencePatterns?.length
    ? referencePatterns
    : config?.missing?.reference?.length
      ? config.missing.reference
      : config?.paths?.length
        ? config.paths
        : downloadPaths(config)
  let reference = await loadLocalReference({
    root,
    files: scanned.files,
    presets: scanned.presets,
    patterns,
    defaultLocale,
  })
  if (!reference) {
    let organization = organizationId ?? config?.organizationId ?? null
    let source = defaultLocale
    if (!projectName && lookupProject) {
      const looked = await lookupProject(project ?? config?.projectId)
      projectName = looked?.name ?? null
      organization ??= looked?.organizationId ?? null
      source ??= looked?.defaultLocale
    }
    if (!projectName || !organization) {
      throw new Error(
        'Found no translation files to compare with, and no published project: pass --reference "<path with %lang%>", or --project <name> with an organizationId in multilocale.json (or --organization), or log in so the project id can be looked up.',
      )
    }
    reference = await loadCdnReference({
      organizationId: organization,
      project: projectName,
      defaultLocale: source ?? 'en',
      fetch,
      locales: publishedLocales ?? locales,
      cacheDirectory,
    })
  }

  const report = analyze({
    usages: scanned.usages,
    dynamic: scanned.dynamic,
    reference,
    locales,
    strict,
    unused,
    implicitKeys: [
      ...scanned.presets.flatMap(preset => preset.implicitKeys || []),
      ...(config?.missing?.implicitKeys || []),
    ],
  })
  return finish(report)
}
