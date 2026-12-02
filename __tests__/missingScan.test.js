/* Copyright 2013 - 2026 Waiterio LLC */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import globToRegExp from '../missing/glob.js'
import { findConfig, runMissing } from '../missing/index.js'
import listSourceFiles from '../missing/listSourceFiles.js'
import { configurePresets, detectPresets, PRESETS } from '../missing/presets.js'
import { formatReport } from '../missing/report.js'
import { resolveImport } from '../missing/resolveImports.js'
import scan from '../missing/scan.js'

let root
const write = (file, content = '') => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), content)
  return file
}

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'multilocale-missing-scan-')),
  )
})
afterEach(() => {
  fs.rmSync(root, { force: true, recursive: true })
})

describe('globs', () => {
  it('matches like .gitignore', () => {
    expect(globToRegExp('**/*.test.js').test('src/a/b.test.js')).toBe(true)
    expect(globToRegExp('*.md').test('docs/deep/README.md')).toBe(true)
    expect(globToRegExp('src/**').test('src/a/b.js')).toBe(true)
    expect(globToRegExp('src/').test('src/a.js')).toBe(true)
    expect(globToRegExp('./app/*.{js,ts}').test('app/x.ts')).toBe(true)
    expect(globToRegExp('app/*.js').test('app/deep/x.js')).toBe(false)
    expect(globToRegExp('a?c.(1)').test('abc.(1)')).toBe(true)
  })
})

describe('source files', () => {
  it('walks a directory outside git, skipping dependency and build output', () => {
    write('src/a.js')
    write('src/b.test.js')
    write('node_modules/lib/index.js')
    write('dist/bundle.js')
    write('.hidden/secret.js')
    expect(listSourceFiles(root, { exclude: ['**/*.test.js'] })).toEqual([
      'src/a.js',
    ])
    expect(listSourceFiles(root, { include: ['src/b*'] })).toEqual([
      'src/b.test.js',
    ])
  })

  it('lists what git tracks plus what it does not ignore', () => {
    write('.gitignore', 'ignored.js\n')
    write('tracked.js')
    write('untracked.js')
    write('ignored.js')
    write('vendor/lib.js')
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', 'tracked.js', '.gitignore'], { cwd: root })
    expect(listSourceFiles(root)).toEqual([
      '.gitignore',
      'tracked.js',
      'untracked.js',
    ])
  })
})

describe('preset detection and configuration', () => {
  it('detects presets from what a codebase declares', () => {
    write(
      'package.json',
      JSON.stringify({
        dependencies: { 'react-i18next': '1' },
        devDependencies: { 'next-intl': '1' },
      }),
    )
    write('android/app/src/main/AndroidManifest.xml')
    write('ios/App.swift')
    write('ios/App.xcodeproj/project.pbxproj')
    write(
      'mobile/pubspec.yaml',
      'dependencies:\n  flutter_localizations:\n    sdk: flutter\n',
    )
    write('Gemfile', "gem 'rails'\n")
    write(
      'composer.json',
      JSON.stringify({ require: { 'laravel/framework': '^11' } }),
    )
    write('manage.py')
    write('app/views.py')
    write('_config.yml')
    write('_data/en/strings.json', '{}')
    const files = listSourceFiles(root)
    expect(detectPresets(root, files)).toEqual([
      'android',
      'apple',
      'flutter',
      'gettext',
      'i18next',
      'jekyll',
      'laravel',
      'next-intl',
      'rails',
    ])
    write('broken/package.json', '{ nope')
    expect(detectPresets(root, listSourceFiles(root))).toContain('i18next')
  })

  it('configures presets from the codebase and multilocale.json', () => {
    const files = [
      write(
        'l10n.yaml',
        'arb-dir: lib/l10n\noutput-class: GalleryLocalizations\n',
      ),
      write(
        'src/i18n.js',
        "i18next.init({ nsSeparator: false, keySeparator: '|' })",
      ),
      write('_layouts/a.html', '{% assign t = site.data.copy %}'),
    ]
    const config = {
      paths: ['_data/%lang%/copy.json'],
      missing: {
        presetOptions: { 'vue-i18n': { keySeparator: '/' } },
        functions: [
          { preset: 'multilocale-react', callee: 'notify', key: 0 },
          { preset: 'apple', callee: ['Text'], keyLabel: 'key' },
        ],
      },
    }
    const [flutter, i18next, jekyll, vue, react, apple] = configurePresets(
      [
        'flutter',
        'i18next',
        'jekyll',
        'vue-i18n',
        'multilocale-react',
        'apple',
      ],
      { root, files, config },
    )
    expect(flutter.accessors.classes).toContain('GalleryLocalizations')
    expect([i18next.namespaceSeparator, i18next.keySeparator]).toEqual([
      null,
      '|',
    ])
    expect([jekyll.dataFiles, jekyll.aliases]).toEqual([['copy'], ['t']])
    expect(vue.keySeparator).toBe('/')
    expect(react.functions[0]).toEqual({ callee: ['notify'], key: 0 })
    expect(apple.calls[0]).toEqual({ callee: ['Text'], keyLabel: 'key' })
    expect(() => configurePresets(['nope'], { root, files, config })).toThrow(
      'Unknown preset "nope"',
    )
    expect(Object.keys(PRESETS)).toHaveLength(13)
  })
})

describe('import resolution', () => {
  it('resolves relative imports with extensions, indexes and TypeScript sources', () => {
    write('src/a.js')
    write('src/dir/index.ts')
    write('src/typed.ts')
    const from = path.join(root, 'src/main.js')
    expect(resolveImport('./a', from, root)).toBe(path.join(root, 'src/a.js'))
    expect(resolveImport('./dir', from, root)).toBe(
      path.join(root, 'src/dir/index.ts'),
    )
    expect(resolveImport('./typed.js', from, root)).toBe(
      path.join(root, 'src/typed.ts'),
    )
    expect(resolveImport('./missing', from, root)).toBeNull()
    expect(resolveImport('node:fs', from, root)).toBeNull()
  })

  it('follows workspace links through exports maps, never into third-party packages', () => {
    write(
      'packages/ui/package.json',
      JSON.stringify({
        exports: { '.': { import: './index.js' }, './components/*': './src/*' },
      }),
    )
    write('packages/ui/index.js')
    write('packages/ui/src/Button.jsx')
    write('packages/plain/package.json', JSON.stringify({ main: 'main.js' }))
    write('packages/plain/main.js')
    write('packages/plain/sub.js')
    write('app/node_modules/.pnpm/lib/package.json', '{}')
    fs.mkdirSync(path.join(root, 'app/node_modules/@scope'), {
      recursive: true,
    })
    fs.symlinkSync(
      path.join(root, 'packages/ui'),
      path.join(root, 'app/node_modules/@scope/ui'),
    )
    fs.symlinkSync(
      path.join(root, 'packages/plain'),
      path.join(root, 'app/node_modules/plain'),
    )
    fs.symlinkSync(
      path.join(root, 'app/node_modules/.pnpm/lib'),
      path.join(root, 'app/node_modules/third'),
    )
    const from = path.join(root, 'app/src/App.jsx')
    expect(resolveImport('@scope/ui', from, root)).toBe(
      path.join(root, 'packages/ui/index.js'),
    )
    expect(resolveImport('@scope/ui/components/Button.jsx', from, root)).toBe(
      path.join(root, 'packages/ui/src/Button.jsx'),
    )
    expect(resolveImport('plain', from, root)).toBe(
      path.join(root, 'packages/plain/main.js'),
    )
    expect(resolveImport('plain/sub', from, root)).toBe(
      path.join(root, 'packages/plain/sub.js'),
    )
    expect(resolveImport('third', from, root)).toBeNull()
    expect(resolveImport('absent', from, root)).toBeNull()
  })
})

describe('scanning', () => {
  it('leaves files under another multilocale.json to their own project', async () => {
    write(
      'package.json',
      JSON.stringify({ dependencies: { '@multilocale/react': '1' } }),
    )
    write('multilocale.json', '{}')
    write('src/App.jsx', "t('App key')")
    write('emails/multilocale.json', '{}')
    write('emails/send.js', "t('Email key')")
    write('README.md', "t('Docs key')")
    const result = await scan({ root })
    expect(result.usages.map(usage => usage.key)).toEqual(['App key'])
    expect(result.presets.map(preset => preset.name)).toEqual([
      'multilocale-react',
    ])
  })

  it('applies a learned function wrapper only where it can be that function', async () => {
    write('package.json', JSON.stringify({ dependencies: { i18next: '1' } }))
    write(
      'src/report.js',
      "export const label = key => t(key)\nconst format = (key, values) => t(key, values)\nformat('Daily recap')",
    )
    write(
      'src/screen.js',
      "import { label } from './report.js'\nlabel('Weekly summary')",
    )
    write(
      'src/money.js',
      "const format = locale => new Intl.NumberFormat(locale).format(1)\nformat('en')\nlabel('Not this one')",
    )
    const { usages } = await scan({ root })
    expect(usages.map(usage => usage.key).sort()).toEqual([
      'Daily recap',
      'Weekly summary',
    ])
  })

  it('leaves tests and their fixtures out', async () => {
    write('package.json', JSON.stringify({ dependencies: { i18next: '1' } }))
    write('src/App.jsx', "t('Save')")
    write('src/App.test.jsx', "t('Fixture')")
    write('test/i18n.test.ts', "t('Also a fixture')")
    write('src/__tests__/Page.jsx', "t('Test page')")
    write('AppTests/Check.swift', 'let x = 1')
    const { usages } = await scan({ root })
    expect(usages.map(usage => usage.key)).toEqual(['Save'])
  })

  it('fails when no preset can be detected', async () => {
    write('a.txt', 'x')
    await expect(scan({ root })).rejects.toThrow('No i18n library detected')
  })

  it('reads wrappers, components and token languages in one pass', async () => {
    write('package.json', JSON.stringify({ dependencies: { 'vue-i18n': '9' } }))
    write(
      'src/mixin.js',
      'export default { methods: { toastError(message) { toast(this.$t(message)) } } }',
    )
    write(
      'src/Page.vue',
      `<template><p>{{ $t(tag.messageKey) }}</p></template>
<script>
export default { data: () => ({ tag: { messageKey: 'From script' } }), mounted() { this.$root.toastError('Wrapped') } }
</script>`,
    )
    write('ios/App.xcodeproj/project.pbxproj')
    write(
      'ios/Keys.swift',
      'enum Keys { static let title = "TITLE" }\nstruct Row { let title: LocalizedStringKey }',
    )
    write(
      'ios/View.swift',
      'Row(title: "ROW")\nNSLocalizedString(Keys.title, comment: "")',
    )
    const result = await scan({ root, presets: ['vue-i18n', 'apple'] })
    const byKey = Object.fromEntries(
      result.usages.map(usage => [usage.key, usage.kind]),
    )
    expect(byKey).toMatchObject({
      'From script': 'call',
      Wrapped: 'wrapper',
      ROW: 'call',
      TITLE: 'call',
    })
  })

  it('follows imports from entry files in import-graph mode', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root })
    write(
      'packages/shared/package.json',
      JSON.stringify({ name: '@app/shared', exports: { './*': './*' } }),
    )
    write('packages/shared/Button.jsx', "export default () => t('Shared key')")
    write(
      'packages/emails/package.json',
      JSON.stringify({ name: '@app/emails' }),
    )
    write('packages/emails/multilocale.json', '{}')
    write('packages/emails/index.js', "t('Email key')")
    write('app/multilocale.json', '{}')
    write(
      'app/package.json',
      JSON.stringify({ dependencies: { '@multilocale/react': '1' } }),
    )
    write(
      'app/pages/Home.jsx',
      "import Button from '@app/shared/Button.jsx'\nimport '@app/emails'\nimport('./Lazy.jsx')\nexport * from './Reexport.js'\nt('Page key')",
    )
    write('app/pages/Lazy.jsx', "t('Lazy key')")
    write('app/pages/Reexport.js', "t('Reexported key')")
    fs.mkdirSync(path.join(root, 'app/node_modules/@app'), { recursive: true })
    fs.symlinkSync(
      path.join(root, 'packages/shared'),
      path.join(root, 'app/node_modules/@app/shared'),
    )
    fs.symlinkSync(
      path.join(root, 'packages/emails'),
      path.join(root, 'app/node_modules/@app/emails'),
    )
    const result = await scan({
      root: path.join(root, 'app'),
      entries: ['pages/**/*.jsx', 'missing.js'],
    })
    expect(result.usages.map(usage => [usage.key, usage.file]).sort()).toEqual([
      ['Lazy key', 'pages/Lazy.jsx'],
      ['Page key', 'pages/Home.jsx'],
      ['Reexported key', 'pages/Reexport.js'],
      ['Shared key', '../packages/shared/Button.jsx'],
    ])
  })
})

describe('running and reporting', () => {
  it('finds the nearest multilocale.json walking up', () => {
    write('app/multilocale.json', JSON.stringify({ projectId: 'a' }))
    write('app/src/x.js')
    expect(findConfig(path.join(root, 'app/src'))).toEqual({
      directory: path.join(root, 'app'),
      config: { projectId: 'a' },
    })
    expect(findConfig('/')).toBeNull()
  })

  it('compares with local files named in multilocale.json and reports', async () => {
    write(
      'multilocale.json',
      JSON.stringify({ paths: ['locales/%lang%.json'] }),
    )
    write(
      'package.json',
      JSON.stringify({ dependencies: { 'react-i18next': '1' } }),
    )
    write(
      'src/App.jsx',
      // oxlint-disable-next-line no-template-curly-in-string -- source text of another language, not a template
      "t('Save'); t('Missing'); t('Half'); t(`dynamic.${x}`)",
    )
    write(
      'locales/en.json',
      JSON.stringify({ Save: 'Save', Half: 'Half', Unused: 'Unused' }),
    )
    write('locales/it.json', JSON.stringify({ Save: 'Salva' }))
    const report = await runMissing({ directory: root, unused: true })
    expect(report).toMatchObject({ presets: ['i18next'], scanned: 1, keys: 3 })
    expect(report.missing.map(item => item.key)).toEqual(['Missing'])
    expect(report.partial.map(item => [item.key, item.missingLocales])).toEqual(
      [['Half', ['it']]],
    )
    expect(report.unused).toEqual(['Unused'])
    const text = formatReport(report, { listDynamic: true })
    expect(text).toContain(
      'compared with local translation files, 2 locales, source en',
    )
    expect(text).toContain('Missing from the project (1)')
    expect(text).toContain('"Half"  missing in 1 (it)')
    // oxlint-disable-next-line no-template-curly-in-string -- source text of another language, not a template
    expect(text).toContain('src/App.jsx:1  t(`dynamic.${x}`)  ~ dynamic.*')
    expect(text).toContain('In the project but not found in the code (1)')
    const overridden = await runMissing({
      directory: root,
      overrides: {
        reference: ['locales/%lang%.json'],
        presets: ['multilocale-react'],
      },
      locales: ['it'],
    })
    expect(overridden.presets).toEqual(['multilocale-react'])
  })

  it('reads the dictionary modules `download` wrote, through a translator of the project’s own', async () => {
    write(
      'multilocale.json',
      JSON.stringify({ projectId: 'p', format: 'esm', extension: 'ts' }),
    )
    write(
      'package.json',
      JSON.stringify({ dependencies: { multilocale: '1' } }),
    )
    write(
      'translate.ts',
      "import dictionaries from './dictionaries.ts'\nexport default function translate(key: string, language?: string) {\n  return dictionaries[language || 'en']?.[key] || dictionaries.en?.[key] || key\n}",
    )
    write(
      'renderReminder.ts',
      "import translate from './translate.ts'\nexport default (language: string) => [translate('Your appointment', language), translate('See you soon', language), translate('Reply STOP', language)]",
    )
    write(
      'translations/en.ts',
      "/* header */\n\nexport default {\n  'Your appointment': 'Your appointment',\n  'See you soon': 'See you soon',\n}\n",
    )
    write(
      'translations/it.ts',
      "const translations = {\n  'Your appointment': 'Il tuo appuntamento',\n} as const\nexport default translations\n",
    )
    const report = await runMissing({ directory: root })
    expect(report).toMatchObject({
      presets: ['multilocale-react'],
      reference: { source: 'local', locales: ['en', 'it'] },
    })
    expect(report.missing.map(item => item.key)).toEqual(['Reply STOP'])
    expect(report.partial.map(item => [item.key, item.missingLocales])).toEqual(
      [['See you soon', ['it']]],
    )
    // a JavaScript i18n library wins over the fallback
    write(
      'package.json',
      JSON.stringify({ dependencies: { 'react-i18next': '1' } }),
    )
    expect(detectPresets(root, listSourceFiles(root))).toEqual(['i18next'])
  })

  it('falls back to the published dictionaries, looking the project up when it has to', async () => {
    write('multilocale.json', JSON.stringify({ projectId: 'f'.repeat(24) }))
    write(
      'package.json',
      JSON.stringify({ dependencies: { '@multilocale/react': '1' } }),
    )
    write('src/App.jsx', "t('Save')")
    const fetch = async url => ({
      ok: true,
      json: async () =>
        url.endsWith('manifest.json') ? { revision: 1, languages: ['en'] } : {},
    })
    const lookupProject = async id => ({
      name: `name-of-${id.slice(0, 2)}`,
      organizationId: 'org',
      defaultLocale: 'en',
    })
    const report = await runMissing({ directory: root, lookupProject, fetch })
    expect(report).toMatchObject({
      project: 'name-of-ff',
      reference: { source: 'cdn', revision: 1 },
    })
    expect(report.missing.map(item => item.key)).toEqual(['Save'])
    const heading = formatReport(report, { project: report.project })
    expect(heading).toContain(
      'name-of-ff: compared with published dictionaries, revision 1',
    )
    await expect(
      runMissing({ directory: root, lookupProject: async () => null, fetch }),
    ).rejects.toThrow('Found no translation files to compare with')
    expect(
      (
        await runMissing({
          directory: root,
          project: 'named',
          organizationId: 'org',
          fetch,
        })
      ).project,
    ).toBe('named')
  })

  it('caps long lists unless asked for all of them', () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      key: `k${index}`,
      namespace: index ? null : 'ns',
      confidence: index === 1 ? 'inferred' : 'static',
      locations: [
        { file: 'a.js', line: index },
        { file: 'b.js', line: 1 },
      ],
      missingLocales: Array.from({ length: 9 }, (__, n) => `l${n}`),
      pluralGaps: index === 2 ? { pl: ['few'] } : {},
    }))
    const report = {
      reference: { source: 'local', locales: ['en'], defaultLocale: 'en' },
      scanned: 1,
      presets: ['x'],
      usages: 1,
      keys: 1,
      missing: many,
      partial: many,
      dynamic: [{ file: 'a.js', line: 1, code: 't(x)', pattern: null }],
      unused: [],
      errors: ['a.js: broken'],
    }
    const capped = formatReport(report)
    expect(capped).toContain('… and 10 more (--all lists them)')
    expect(capped).toContain('ns:"k0"  a.js:0 (+1)')
    expect(capped).toContain('[inferred from a dynamic call]')
    expect(capped).toContain('missing in 9 (l0, l1, l2, l3, l4, l5, l6, l7, …)')
    expect(capped).toContain('plural forms missing in 1')
    expect(capped).toContain(
      '1 keys are built at runtime and could not be checked (--dynamic lists them)',
    )
    expect(capped).toContain('Files that could not be parsed (1)')
    expect(formatReport(report, { all: true })).not.toContain(
      'more (--all lists them)',
    )
  })
})
