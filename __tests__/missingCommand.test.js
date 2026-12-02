/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ensureAuth: vi.fn(),
  fail: vi.fn(),
  getProject: vi.fn(),
  log: vi.fn(),
  printJson: vi.fn(),
  resolveCredential: vi.fn(() => ({ mode: null })),
  runMissing: vi.fn(),
}))

vi.mock('@monorepool/agentfirst/output.js', async importOriginal => ({
  ...(await importOriginal()),
  fail: (...args) => mocks.fail(...args),
  printJson: (...args) => mocks.printJson(...args),
}))
vi.mock('@monorepool/agentfirst/resolveCredential.js', () => ({
  default: (...args) => mocks.resolveCredential(...args),
}))
vi.mock('@multilocale/client/getProject.js', () => ({
  default: (...args) => mocks.getProject(...args),
}))
vi.mock('../ensureAuth.js', () => ({
  default: (...args) => mocks.ensureAuth(...args),
}))
vi.mock('../missing/index.js', () => ({
  runMissing: (...args) => mocks.runMissing(...args),
}))

const {
  default: missingCommand,
  dictionaryCache,
  list,
} = await import('../missingCommand.js')

describe('flag lists', () => {
  it('splits on commas outside glob braces', () => {
    expect(list('index.jsx, pages/**/*.{js,jsx,ts,tsx},{a,{b,c}}/x,,')).toEqual(
      ['index.jsx', 'pages/**/*.{js,jsx,ts,tsx}', '{a,{b,c}}/x'],
    )
    expect(list('a}b,c')).toEqual(['a}b', 'c'])
  })
})

const report = (extra = {}) => ({
  project: 'app',
  presets: ['i18next'],
  scanned: 2,
  usages: 3,
  keys: 2,
  reference: { source: 'local', locales: ['en'], defaultLocale: 'en' },
  missing: [],
  partial: [],
  dynamic: [],
  errors: [],
  ...extra,
})

const invoke = async (...argv) => {
  await missingCommand().parseAsync(argv, { from: 'user' })
}

describe('multilocale missing', () => {
  beforeEach(() => {
    process.exitCode = undefined
    vi.spyOn(console, 'log').mockImplementation((...args) => mocks.log(...args))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    process.exitCode = undefined
  })

  it('passes every flag through and prints the report', async () => {
    mocks.runMissing.mockResolvedValue(report())
    await invoke(
      'apps/web',
      '--preset',
      'i18next, vue-i18n',
      '--include',
      'src/**',
      '--exclude',
      '**/*.test.js',
      '--entry',
      'src/index.tsx',
      '--reference',
      'locales/%lang%.json',
      '--locales',
      'it,de',
      '--default-locale',
      'en',
      '--strict',
      '--unused',
      '--project',
      'web',
      '--organization',
      'org',
      '--dynamic',
      '--all',
    )
    expect(mocks.runMissing).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: 'apps/web',
        presets: ['i18next', 'vue-i18n'],
        include: ['src/**'],
        exclude: ['**/*.test.js'],
        entries: ['src/index.tsx'],
        reference: ['locales/%lang%.json'],
        locales: ['it', 'de'],
        defaultLocale: 'en',
        strict: true,
        unused: true,
        project: 'web',
        organizationId: 'org',
      }),
    )
    expect(mocks.log.mock.calls[0][0]).toContain(
      'app: compared with local translation files',
    )
    expect(process.exitCode).toBeUndefined()
  })

  it('exits 1 on findings unless told not to, and prints JSON on request', async () => {
    mocks.runMissing.mockResolvedValue(
      report({ missing: [{ key: 'x', locations: [{ file: 'a', line: 1 }] }] }),
    )
    await invoke('--json')
    expect(mocks.printJson).toHaveBeenCalledWith(
      expect.objectContaining({ project: 'app' }),
    )
    expect(process.exitCode).toBe(1)
    process.exitCode = undefined
    await invoke('--fail-on', 'none')
    expect(process.exitCode).toBeUndefined()
    mocks.runMissing.mockResolvedValue(
      report({
        partial: [
          {
            key: 'x',
            missingLocales: ['it'],
            pluralGaps: {},
            locations: [{ file: 'a', line: 1 }],
          },
        ],
      }),
    )
    await invoke('--fail-on', 'missing')
    expect(process.exitCode).toBeUndefined()
    await invoke('--fail-on', 'partial')
    expect(process.exitCode).toBe(1)
  })

  it('rejects an unknown --fail-on value and reports runtime errors', async () => {
    await invoke('--fail-on', 'everything', '--json')
    expect(mocks.fail).toHaveBeenCalledWith(
      new Error(
        '--fail-on accepts missing, partial, stale or none, not everything',
      ),
      { json: true },
    )
    mocks.runMissing.mockRejectedValue(new Error('no reference'))
    await invoke()
    expect(mocks.fail).toHaveBeenLastCalledWith(new Error('no reference'), {
      json: undefined,
    })
  })

  it('looks a project id up only with a stored credential, never by logging in', async () => {
    mocks.runMissing.mockImplementation(async ({ lookupProject }) =>
      report({ project: (await lookupProject('id'))?.name ?? null }),
    )
    await invoke()
    expect(mocks.ensureAuth).not.toHaveBeenCalled()
    expect(mocks.log.mock.calls.at(-1)[0]).not.toContain(': compared')
    mocks.resolveCredential.mockReturnValue({ mode: 'token' })
    mocks.getProject.mockResolvedValue({ name: 'looked-up' })
    await invoke()
    expect(mocks.ensureAuth).toHaveBeenCalledTimes(1)
    expect(mocks.getProject).toHaveBeenCalledWith('id')
    expect(mocks.log.mock.calls.at(-1)[0]).toContain('looked-up: compared')
    mocks.runMissing.mockImplementation(async ({ lookupProject }) =>
      report({ project: await lookupProject(undefined) }),
    )
    await invoke()
    expect(mocks.log.mock.calls.at(-1)[0]).toContain('compared with')
  })
})

describe('dictionary cache', () => {
  it('lives in the user cache directory unless one is named', () => {
    expect(dictionaryCache({ MULTILOCALE_CACHE_DIR: '/tmp/m' })).toBe('/tmp/m')
    expect(dictionaryCache({ XDG_CACHE_HOME: '/xdg' })).toBe(
      path.join('/xdg', 'multilocale', 'dictionaries'),
    )
    expect(dictionaryCache({})).toBe(
      path.join(os.homedir(), '.cache', 'multilocale', 'dictionaries'),
    )
  })
})

describe('multilocale missing with a baseline', () => {
  let directory
  beforeEach(() => {
    process.exitCode = undefined
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-command-'))
    vi.spyOn(console, 'log').mockImplementation((...args) => mocks.log(...args))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    fs.rmSync(directory, { recursive: true, force: true })
    process.exitCode = undefined
  })

  it('checks only the named files, with the cache and the default baseline', async () => {
    mocks.runMissing.mockResolvedValue(report())
    await invoke('--files', 'src/a.js,src/b.js')
    expect(mocks.runMissing).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [path.resolve('src/a.js'), path.resolve('src/b.js')],
        baseline: undefined,
        cacheDirectory: dictionaryCache(),
      }),
    )
    await invoke('--baseline', 'accepted.json', '--no-cache')
    expect(mocks.runMissing).toHaveBeenLastCalledWith(
      expect.objectContaining({
        files: [],
        baseline: 'accepted.json',
        cacheDirectory: null,
      }),
    )
    await invoke('--no-baseline')
    expect(mocks.runMissing).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseline: false }),
    )
  })

  it('counts accepted gaps and fails on stale entries only when asked', async () => {
    mocks.runMissing.mockResolvedValue(
      report({
        baselineFile: path.join(directory, 'multilocale.baseline.json'),
        accepted: {
          missing: [{ key: 'a', locations: [{ file: 'x', line: 1 }] }],
          partial: [],
        },
        stale: ['gone'],
      }),
    )
    await invoke()
    const output = mocks.log.mock.calls.at(-1)[0]
    expect(output).toContain('Accepted in multilocale.baseline.json: 1')
    expect(output).toContain(
      'No longer found, remove from multilocale.baseline.json (1)\n  "gone"',
    )
    expect(process.exitCode).toBeUndefined()
    await invoke('--fail-on', 'missing,stale')
    expect(process.exitCode).toBe(1)
  })

  it('writes every gap found as accepted, keeping reasons, and removes an empty baseline', async () => {
    const file = path.join(directory, 'multilocale.baseline.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        accepted: { kept: { category: 'missing', reason: 'Tenant name' } },
      }),
    )
    mocks.runMissing.mockResolvedValue(
      report({
        baselineFile: file,
        missing: [
          { key: 'kept', locations: [{ file: 'x', line: 1 }] },
          { key: 'new', locations: [{ file: 'x', line: 2 }] },
        ],
      }),
    )
    await invoke('--write-baseline')
    expect(mocks.runMissing).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseline: false }),
    )
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      accepted: {
        kept: { category: 'missing', reason: 'Tenant name' },
        new: { category: 'missing', reason: '' },
      },
    })
    expect(mocks.log).toHaveBeenLastCalledWith(`Accepted 2 gaps in ${file}`)
    mocks.runMissing.mockResolvedValue(report({ baselineFile: file }))
    await invoke('--write-baseline', '--json')
    expect(fs.existsSync(file)).toBe(false)
    expect(mocks.printJson).toHaveBeenLastCalledWith({
      file,
      entries: 0,
      project: 'app',
    })
    await invoke('--write-baseline')
    expect(mocks.log).toHaveBeenLastCalledWith(
      `No gaps to accept: ${file} is not needed`,
    )
    const named = path.join(directory, 'named.json')
    await invoke('--write-baseline', '--baseline', named)
    expect(mocks.log).toHaveBeenLastCalledWith(
      `No gaps to accept: ${named} is not needed`,
    )
  })

  it('refuses to write a baseline from part of the code or with nowhere to put it', async () => {
    await invoke('--write-baseline', '--files', 'a.js')
    expect(mocks.fail).toHaveBeenLastCalledWith(
      new Error(
        '--write-baseline records what a whole scan finds: drop --files',
      ),
      { json: undefined },
    )
    mocks.runMissing.mockResolvedValue(report({ baselineFile: null }))
    await invoke('--write-baseline')
    expect(mocks.fail).toHaveBeenLastCalledWith(
      new Error(
        'Nowhere to write the baseline: pass --baseline <file>, or run where a multilocale.json is',
      ),
      { json: undefined },
    )
  })
})
