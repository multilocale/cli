/* Copyright 2013 - 2026 Waiterio LLC */

import path from 'node:path'

import { fail, printJson, withJson } from '@monorepool/agentfirst/output.js'
import resolveCredential from '@monorepool/agentfirst/resolveCredential.js'
import getProjectModule from '@multilocale/client/getProject.js'
import commander from 'commander'

import cliConfig from './cliConfig.js'
import ensureAuth from './ensureAuth.js'
import { BASELINE_FILE, writeBaseline } from './missing/baseline.js'
import { dictionaryCache } from './missing/cache.js'
import { runMissing } from './missing/index.js'
import { formatReport } from './missing/report.js'
import session from './sessionStore.js'

const getProject = getProjectModule.default || getProjectModule
const CATEGORIES = new Set(['missing', 'none', 'partial', 'stale'])

export { dictionaryCache }

// Comma-separated, except inside a glob's braces: `pages/**/*.{js,tsx},index.js`
export function list(value) {
  const items = []
  let current = ''
  let depth = 0
  for (const character of value) {
    if (character === '{') depth += 1
    if (character === '}') depth = Math.max(0, depth - 1)
    if (character === ',' && depth === 0) {
      items.push(current)
      current = ''
    } else {
      current += character
    }
  }
  items.push(current)
  return items.map(item => item.trim()).filter(Boolean)
}

// Looking a project id up needs the API; a scan never starts a browser login
// for it, so it only asks when a session or a key is already stored.
async function lookupProject(projectIdOrName) {
  if (!projectIdOrName) return null
  const { mode } = resolveCredential({
    session,
    envKeyName: cliConfig.ENV_KEY_NAME,
  })
  if (!mode) return null
  await ensureAuth()
  return getProject(projectIdOrName)
}

function missingCommand() {
  const command = new commander.Command('missing')
  command.description(
    'find translation keys the code uses that the project lacks, or has only in some locales',
  )
  command.argument('[directory]', 'directory to scan', '.')
  command.option(
    '--project [project]',
    'project id or name (default: projectId in multilocale.json)',
  )
  command.option(
    '--organization [organizationId]',
    'organization id, to read published dictionaries without logging in',
  )
  command.option(
    '--preset <presets>',
    'comma-separated i18n libraries, instead of detecting them',
  )
  command.option(
    '--include <globs>',
    'comma-separated paths to scan, relative to the directory',
  )
  command.option('--exclude <globs>', 'comma-separated paths to skip')
  command.option(
    '--entry <files>',
    'comma-separated entry files: follow their imports into workspace packages',
  )
  command.option(
    '--files <paths>',
    'comma-separated files: check only the keys they use, as a pre-commit hook does',
  )
  command.option(
    '--baseline <file>',
    `gaps to accept, each with a reason (default: ${BASELINE_FILE} next to multilocale.json)`,
  )
  command.option('--no-baseline', 'report every gap, accepted or not')
  command.option(
    '--write-baseline',
    'accept every gap found now: write them to the baseline file, keeping each reason',
  )
  command.option(
    '--no-cache',
    'download published dictionaries again even when that version is cached',
  )
  command.option(
    '--reference <paths>',
    'comma-separated translation files to compare with, using %lang% and %ns%',
  )
  command.option(
    '--locales <locales>',
    'comma-separated locales to check (default: all)',
  )
  command.option(
    '--default-locale <locale>',
    'the source locale (default: detected, else en)',
  )
  command.option('--strict', 'ignore keys inferred from dynamic calls')
  command.option('--unused', 'also list keys the project has that no code uses')
  command.option(
    '--dynamic',
    'list the call sites whose key is built at runtime',
  )
  command.option(
    '--all',
    'list every finding instead of the first 50 of each kind',
  )
  command.option(
    '--fail-on <categories>',
    'exit 1 when any of these is found: missing, partial, stale (accepted gaps that are gone) or none',
    'missing,partial',
  )
  withJson(command)
  command.action(async (directory, options) => {
    try {
      const failOn = list(options.failOn)
      const unknown = failOn.filter(category => !CATEGORIES.has(category))
      if (unknown.length) {
        throw new Error(
          `--fail-on accepts missing, partial, stale or none, not ${unknown.join(', ')}`,
        )
      }
      if (options.writeBaseline && options.files) {
        throw new Error(
          '--write-baseline records what a whole scan finds: drop --files',
        )
      }
      const files = options.files
        ? list(options.files).map(file => path.resolve(file))
        : []
      const report = await runMissing({
        directory,
        presets: options.preset ? list(options.preset) : undefined,
        include: options.include ? list(options.include) : [],
        exclude: options.exclude ? list(options.exclude) : [],
        entries: options.entry ? list(options.entry) : [],
        files,
        reference: options.reference ? list(options.reference) : undefined,
        locales: options.locales ? list(options.locales) : undefined,
        defaultLocale: options.defaultLocale,
        strict: Boolean(options.strict),
        unused: Boolean(options.unused),
        project: options.project,
        organizationId: options.organization,
        lookupProject,
        cacheDirectory: options.cache === false ? null : dictionaryCache(),
        baseline: options.writeBaseline
          ? false
          : options.baseline === false
            ? false
            : options.baseline,
      })
      if (options.writeBaseline) {
        const target =
          typeof options.baseline === 'string'
            ? path.resolve(options.baseline)
            : report.baselineFile
        if (!target) {
          throw new Error(
            'Nowhere to write the baseline: pass --baseline <file>, or run where a multilocale.json is',
          )
        }
        const written = writeBaseline(target, report)
        const message = written.entries
          ? `Accepted ${written.entries} gaps in ${target}`
          : `No gaps to accept: ${target} is not needed`
        if (options.json) printJson({ ...written, project: report.project })
        else console.log(message)
        return
      }
      if (options.json) printJson(report)
      else {
        console.log(
          formatReport(report, {
            all: options.all,
            listDynamic: options.dynamic,
            project: report.project,
          }),
        )
      }
      const found =
        (failOn.includes('missing') && report.missing.length) ||
        (failOn.includes('partial') && report.partial.length) ||
        (failOn.includes('stale') && report.stale?.length)
      if (found) process.exitCode = 1
    } catch (error) {
      fail(error, { json: options.json })
    }
  })
  return command
}

export default missingCommand
