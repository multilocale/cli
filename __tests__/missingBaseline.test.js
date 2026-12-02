/* Copyright 2013 - 2026 Waiterio LLC */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyBaseline,
  BASELINE_FILE,
  baselineDocument,
  findingId,
  readBaseline,
  writeBaseline,
} from '../missing/baseline.js'
import { gitEnvironment } from '../missing/gitEnvironment.js'
import { runMissing } from '../missing/index.js'
import listSourceFiles from '../missing/listSourceFiles.js'
import { loadCdnReference } from '../missing/references.js'
import { formatReport } from '../missing/report.js'
import scan from '../missing/scan.js'

let root
const write = (file, content = '') => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), content)
  return path.join(root, file)
}
const finding = (key, extra = {}) => ({
  key,
  locations: [{ file: 'a.js', line: 1 }],
  ...extra,
})

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'multilocale-missing-baseline-')),
  )
})
afterEach(() => {
  fs.rmSync(root, { force: true, recursive: true })
})

describe('baseline file', () => {
  it('reads accepted gaps and rejects a file it cannot trust', () => {
    expect(readBaseline(null)).toBeNull()
    expect(readBaseline(path.join(root, 'none.json'))).toBeNull()
    const file = write(
      BASELINE_FILE,
      JSON.stringify({
        accepted: {
          a: { category: 'partial', reason: 'Copy pending' },
          b: {},
          c: { reason: 7 },
        },
      }),
    )
    expect([...readBaseline(file).entries]).toEqual([
      ['a', { category: 'partial', reason: 'Copy pending' }],
      ['b', { category: 'missing', reason: '' }],
      ['c', { category: 'missing', reason: '' }],
    ])
    write('broken.json', '{')
    expect(() => readBaseline(path.join(root, 'broken.json'))).toThrow(
      'broken.json is not valid JSON',
    )
    write('list.json', JSON.stringify({ accepted: ['a'] }))
    expect(() => readBaseline(path.join(root, 'list.json'))).toThrow(
      'needs an "accepted" object',
    )
    write('none.json', JSON.stringify({}))
    expect(() => readBaseline(path.join(root, 'none.json'))).toThrow(
      'needs an "accepted" object',
    )
    write('odd.json', JSON.stringify({ accepted: { a: { category: 'gone' } } }))
    expect(() => readBaseline(path.join(root, 'odd.json'))).toThrow(
      '"a" has category "gone", not missing or partial',
    )
  })

  it('names a namespaced key with its namespace', () => {
    expect(findingId(finding('save', { namespace: 'common' }))).toBe(
      'common:save',
    )
    expect(findingId(finding('save'))).toBe('save')
  })

  it('accepts listed gaps, lets a missing key progress to partial, and finds stale entries', () => {
    const baseline = {
      file: 'x',
      entries: new Map([
        ['missing-then-partial', { category: 'missing', reason: '' }],
        ['still-missing', { category: 'missing', reason: '' }],
        ['partial-then-missing', { category: 'partial', reason: '' }],
        ['fixed', { category: 'missing', reason: '' }],
      ]),
    }
    const report = {
      keys: 5,
      missing: [
        finding('still-missing'),
        finding('partial-then-missing'),
        finding('new'),
      ],
      partial: [finding('missing-then-partial', { missingLocales: ['it'] })],
    }
    const applied = applyBaseline(report, baseline)
    expect(applied.missing.map(item => item.key)).toEqual([
      'partial-then-missing',
      'new',
    ])
    expect(applied.partial).toEqual([])
    expect(applied.accepted.missing.map(item => item.key)).toEqual([
      'still-missing',
    ])
    expect(applied.accepted.partial.map(item => item.key)).toEqual([
      'missing-then-partial',
    ])
    expect(applied.stale).toEqual(['fixed', 'partial-then-missing'])
    expect(applied.keys).toBe(5)
    expect(applyBaseline(report, baseline, { complete: false }).stale).toEqual(
      [],
    )
    expect(applyBaseline(report, null)).toBe(report)
  })

  it('records every gap, keeps reasons and sorts by code point', () => {
    const previous = {
      entries: new Map([['b', { category: 'missing', reason: 'Why b' }]]),
    }
    expect(
      baselineDocument(
        {
          accepted: { missing: [finding('b')], partial: [finding('Z')] },
          missing: [finding('a')],
          partial: [finding('a')],
        },
        previous,
      ),
    ).toEqual({
      accepted: {
        Z: { category: 'partial', reason: '' },
        a: { category: 'missing', reason: '' },
        b: { category: 'missing', reason: 'Why b' },
      },
    })
    expect(baselineDocument({ missing: [], partial: [] })).toEqual({
      accepted: {},
    })
  })

  it('writes the file, and removes it once nothing is left to accept', () => {
    const file = path.join(root, 'deep', BASELINE_FILE)
    expect(
      writeBaseline(file, { missing: [finding('a')], partial: [] }),
    ).toEqual({ file, entries: 1 })
    expect(fs.readFileSync(file, 'utf8')).toBe(
      '{\n  "accepted": {\n    "a": {\n      "category": "missing",\n      "reason": ""\n    }\n  }\n}\n',
    )
    expect(writeBaseline(file, { missing: [], partial: [] })).toEqual({
      file,
      entries: 0,
    })
    expect(fs.existsSync(file)).toBe(false)
    expect(writeBaseline(file, { missing: [], partial: [] }).entries).toBe(0)
  })
})

describe('scanning named files only', () => {
  it('reads just those files, with the project’s exclusions and ownership', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root })
    write(
      'app/package.json',
      JSON.stringify({ dependencies: { '@multilocale/react': '1' } }),
    )
    write('app/multilocale.json', '{}')
    write('app/pages/Home.jsx', "import './Other.jsx'\nt('Home key')")
    write('app/pages/Other.jsx', "t('Other key')")
    write('app/pages/__tests__/Home.test.jsx', "t('Test key')")
    write('app/scripts/build.js', "t('Script key')")
    write('app/widgets/multilocale.json', '{}')
    write('app/widgets/Widget.jsx', "t('Widget key')")
    write('shared/Button.jsx', "t('Shared key')")
    write('shared/__tests__/Button.test.jsx', "t('Shared test key')")
    write('emails/multilocale.json', '{}')
    write('emails/index.js', "t('Email key')")
    const result = await scan({
      root: path.join(root, 'app'),
      config: { missing: { exclude: ['scripts/**'] } },
      files: [
        'pages/Home.jsx',
        'pages/Home.jsx',
        path.join(root, 'app/pages/__tests__/Home.test.jsx'),
        'scripts/build.js',
        'widgets/Widget.jsx',
        'pages/Gone.jsx',
        path.join(root, 'shared/Button.jsx'),
        path.join(root, 'shared/__tests__/Button.test.jsx'),
        path.join(root, 'shared/Gone.jsx'),
        path.join(root, 'emails/index.js'),
      ],
    })
    expect(result.usages.map(usage => [usage.key, usage.file])).toEqual([
      ['Home key', 'pages/Home.jsx'],
      ['Shared key', '../shared/Button.jsx'],
    ])
    expect(result.scanned).toBe(2)
  })
})

describe('running with a baseline and a named project', () => {
  const fetch = vi.fn(async url => ({
    ok: true,
    status: 200,
    json: async () =>
      url.endsWith('manifest.json')
        ? { revision: 3, languages: ['en', 'it'] }
        : { Present: 'Present' },
  }))

  it('reads the project name from multilocale.json, never looking it up', async () => {
    write(
      'multilocale.json',
      JSON.stringify({
        projectId: 'f'.repeat(24),
        projectName: 'named-app',
        organizationId: 'org',
      }),
    )
    write(
      'package.json',
      JSON.stringify({ dependencies: { '@multilocale/react': '1' } }),
    )
    write('src/App.jsx', "t('Present')\nt('Accepted')\nt('New')")
    write(
      BASELINE_FILE,
      JSON.stringify({
        accepted: {
          Accepted: { category: 'missing', reason: 'Tenant name' },
          Fixed: { category: 'missing', reason: '' },
        },
      }),
    )
    const lookupProject = vi.fn()
    const report = await runMissing({
      directory: root,
      lookupProject,
      fetch,
      locales: ['en'],
    })
    expect(lookupProject).not.toHaveBeenCalled()
    expect(report).toMatchObject({
      project: 'named-app',
      baselineFile: path.join(root, BASELINE_FILE),
      stale: ['Fixed'],
    })
    expect(report.missing.map(item => item.key)).toEqual(['New'])
    expect(report.accepted.missing.map(item => item.key)).toEqual(['Accepted'])
    // only the source locale was downloaded
    expect(fetch.mock.calls.map(([url]) => url).join(' ')).not.toContain(
      `${Buffer.from('it').toString('hex')}.json`,
    )

    const partial = await runMissing({
      directory: root,
      fetch,
      files: [path.join(root, 'src/App.jsx')],
    })
    expect(partial.stale).toEqual([])
    const unbaselined = await runMissing({
      directory: root,
      fetch,
      baseline: false,
    })
    expect(unbaselined.baselineFile).toBeNull()
    expect(unbaselined.accepted).toBeUndefined()
    expect(unbaselined.missing.map(item => item.key)).toEqual([
      'Accepted',
      'New',
    ])
    write('other.json', JSON.stringify({ accepted: { New: {} } }))
    const named = await runMissing({
      directory: root,
      fetch,
      baseline: path.join(root, 'other.json'),
    })
    expect(named.missing.map(item => item.key)).toEqual(['Accepted'])
    // asked for another project by id, the configured name does not apply
    await expect(
      runMissing({ directory: root, fetch, project: 'e'.repeat(24) }),
    ).rejects.toThrow('Found no translation files to compare with')
  })
})

describe('inside a git hook', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('drops the variables that tie git to one repository', () => {
    expect(
      gitEnvironment({
        GIT_DIR: '/repo/.git',
        GIT_INDEX_FILE: '/repo/.git/index',
        GIT_WORK_TREE: '/repo',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.fsmonitor',
        GIT_CONFIG_VALUE_0: 'false',
        GIT_AUTHOR_NAME: 'Kept',
        PATH: '/usr/bin',
      }),
    ).toEqual({ GIT_AUTHOR_NAME: 'Kept', PATH: '/usr/bin' })
  })

  it('lists a package and follows its imports while GIT_DIR names the repository', async () => {
    write('.gitignore', 'node_modules\n')
    write('app/multilocale.json', '{}')
    write(
      'app/package.json',
      JSON.stringify({
        dependencies: { '@multilocale/react': '1', '@fixture/ui': '1' },
      }),
    )
    write(
      'app/index.jsx',
      "import Button from '@fixture/ui/Button.jsx'\nt('Home key')\nexport default Button",
    )
    write('ui/package.json', JSON.stringify({ name: '@fixture/ui' }))
    write('ui/Button.jsx', "export default () => t('Shared key')")
    fs.mkdirSync(path.join(root, 'app/node_modules/@fixture'), {
      recursive: true,
    })
    fs.symlinkSync(
      '../../../ui',
      path.join(root, 'app/node_modules/@fixture/ui'),
    )
    execFileSync('git', ['init', '-q'], { cwd: root, env: gitEnvironment() })
    execFileSync('git', ['add', '.'], { cwd: root, env: gitEnvironment() })
    // what git exports to a pre-commit hook
    vi.stubEnv('GIT_DIR', path.join(root, '.git'))
    vi.stubEnv('GIT_INDEX_FILE', path.join(root, '.git', 'index'))

    const listed = listSourceFiles(path.join(root, 'app'))
    expect(listed).toContain('index.jsx')
    expect(listed.filter(file => file.startsWith('ui/'))).toEqual([])
    const result = await scan({
      root: path.join(root, 'app'),
      entries: ['index.jsx'],
    })
    expect(result.usages.map(usage => usage.key).sort()).toEqual([
      'Home key',
      'Shared key',
    ])
  })
})

describe('a pre-commit check of named files', () => {
  const hex = text => Buffer.from(text).toString('hex')
  const fetch = vi.fn(async url => ({
    ok: true,
    status: 200,
    json: async () =>
      url.endsWith('manifest.json')
        ? { revision: 4, languages: ['en', 'it'] }
        : { Present: 'Present' },
  }))
  const project = () => {
    write(
      'multilocale.json',
      JSON.stringify({
        projectId: 'f'.repeat(24),
        projectName: 'named-app',
        organizationId: 'org',
      }),
    )
    write(
      'package.json',
      JSON.stringify({ dependencies: { '@multilocale/react': '1' } }),
    )
  }

  it('downloads only the published locales it is asked for', async () => {
    project()
    const file = write('src/App.jsx', "t('Present')\nt('New')")
    const report = await runMissing({
      directory: root,
      fetch,
      files: [file],
      publishedLocales: ['en'],
    })
    expect(report.missing.map(item => item.key)).toEqual(['New'])
    const urls = fetch.mock.calls.map(([url]) => url).join(' ')
    expect(urls).toContain(`${hex('en')}.json`)
    expect(urls).not.toContain(`${hex('it')}.json`)
  })

  it('reads no dictionary for files that use no key', async () => {
    project()
    const file = write('src/plain.js', 'export const plain = 1')
    fetch.mockClear()
    const report = await runMissing({ directory: root, fetch, files: [file] })
    expect(fetch).not.toHaveBeenCalled()
    expect(report).toMatchObject({
      project: 'named-app',
      scanned: 1,
      missing: [],
      partial: [],
      reference: { source: 'none', locales: [] },
    })
    expect(formatReport(report, { project: report.project })).toContain(
      'named-app: nothing to compare: the files use no keys',
    )
  })
})

describe('published dictionaries for a check', () => {
  const hex = value => Buffer.from(value).toString('hex')
  const ok = body => ({ ok: true, status: 200, json: async () => body })

  it('downloads only the wanted locales, caches each version and drops older ones', async () => {
    let revision = 1
    const fetch = vi.fn(async url =>
      url.endsWith('manifest.json')
        ? ok({ revision, build: 'b', languages: ['en', 'it', 'pt_BR'] })
        : ok(
            url.includes(`${hex('it')}.json`)
              ? { Save: 'Salva' }
              : { Save: 'Save' },
          ),
    )
    const options = {
      organizationId: 'org',
      project: 'app',
      fetch,
      cacheDirectory: path.join(root, 'cache'),
    }
    const first = await loadCdnReference({ ...options, locales: ['it'] })
    expect([...first.locales.keys()].sort()).toEqual(['en', 'it'])
    expect(fetch).toHaveBeenCalledTimes(3)
    const second = await loadCdnReference({ ...options, locales: ['it'] })
    expect(second.locales.get('it').get('Save').value).toBe('Salva')
    expect(fetch).toHaveBeenCalledTimes(4)
    revision = 2
    await loadCdnReference(options)
    expect(fetch).toHaveBeenCalledTimes(8)
    expect(
      fs.readdirSync(path.join(root, 'cache', hex('org'), hex('app'))),
    ).toEqual(['v2-b'])
    // an unreadable cached copy is downloaded again
    fs.writeFileSync(
      path.join(
        root,
        'cache',
        hex('org'),
        hex('app'),
        'v2-b',
        `${hex('en')}.json`,
      ),
      '{',
    )
    await loadCdnReference({ ...options, locales: ['en'] })
    expect(fetch).toHaveBeenCalledTimes(10)
  })

  it('works without a cache, and when the cache cannot be written', async () => {
    const fetch = vi.fn(async url =>
      url.endsWith('manifest.json')
        ? ok({ revision: 1, languages: ['en'] })
        : ok({ Save: 'Save' }),
    )
    const reference = await loadCdnReference({
      organizationId: 'org',
      project: 'app',
      fetch,
    })
    expect(reference.locales.get('en').get('Save').value).toBe('Save')
    write('blocked', 'a file where the cache directory should be')
    const blocked = await loadCdnReference({
      organizationId: 'org',
      project: 'app',
      fetch,
      cacheDirectory: path.join(root, 'blocked'),
    })
    expect(blocked.locales.size).toBe(1)
  })

  it('retries a throttled or dropped request, and fails on a dictionary it cannot read', async () => {
    let calls = 0
    const throttled = vi.fn(async url => {
      calls += 1
      if (calls === 1) return { ok: false, status: 403 }
      if (calls === 2) throw new Error('socket hang up')
      if (calls === 3) return { ok: false, status: 503 }
      return url.endsWith('manifest.json')
        ? ok({ revision: 1, languages: ['en'] })
        : ok({ Save: 'Save' })
    })
    const reference = await loadCdnReference({
      organizationId: 'org',
      project: 'app',
      fetch: throttled,
      retryDelays: [0, 0, 0],
    })
    expect(reference.locales.has('en')).toBe(true)
    expect(throttled).toHaveBeenCalledTimes(5)

    await expect(
      loadCdnReference({
        organizationId: 'org',
        project: 'app',
        fetch: async () => {
          throw new Error('offline')
        },
        retryDelays: [0],
      }),
    ).rejects.toThrow('offline')

    await expect(
      loadCdnReference({
        organizationId: 'org',
        project: 'app',
        fetch: async url =>
          url.endsWith('manifest.json')
            ? ok({ revision: 1, languages: ['en'] })
            : { ok: false, status: 404 },
        retryDelays: [],
      }),
    ).rejects.toThrow(
      'Could not download the en dictionary of project "app" (HTTP 404)',
    )
  })
})
