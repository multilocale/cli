/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { analyze, groupUsages, pluralCategories } from '../missing/analyze.js'
import { downloadPaths } from '../missing/index.js'
import { configurePresets } from '../missing/presets.js'
import {
  flatten,
  loadCdnReference,
  loadLocalReference,
  normalizeLocale,
  parseModuleDictionary,
  parsePhpArray,
  parsePo,
  parseStrings,
  pathMatcher,
} from '../missing/references.js'

let root
const write = (file, content) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), content)
  return file
}
const presets = (...names) =>
  configurePresets(names, { root, files: [], config: null })
const entries = (reference, locale) =>
  Object.fromEntries(
    [...reference.locales.get(locale)].map(([key, entry]) => [
      key,
      entry.translated ? entry.value : null,
    ]),
  )

beforeEach(() => {
  root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'multilocale-missing-references-'),
  )
})
afterEach(() => {
  fs.rmSync(root, { force: true, recursive: true })
})

describe('locale names', () => {
  it('normalizes every platform spelling to BCP 47', () => {
    expect(
      [
        'values-pt-rBR',
        'values-b+sr+Latn',
        'pt_BR',
        'zh-hans',
        'en.lproj',
        'ES',
        'values',
        'es-419',
      ].map(normalizeLocale),
    ).toEqual([
      'pt-BR',
      'sr-Latn',
      'pt-BR',
      'zh-Hans',
      'en',
      'es',
      '',
      'es-419',
    ])
    expect(normalizeLocale(null)).toBeNull()
  })

  it('matches paths with %lang% and %ns%', () => {
    expect(
      pathMatcher('locales/%lang%/%ns%.json').exec('public/locales/en/app.json')
        .groups,
    ).toEqual({ lang: 'en', ns: 'app' })
    expect(pathMatcher('./**/%lang%.json').test('src/deep/lang/it.json')).toBe(
      true,
    )
    expect(pathMatcher('messages/%lang%.json').test('messages/en.yaml')).toBe(
      false,
    )
  })
})

describe('file formats', () => {
  it('reads dictionary modules without running them', async () => {
    const read = async (source, file = 'translations/it.ts') =>
      Object.fromEntries(await parseModuleDictionary(source, file))
    expect(
      await read(
        // oxlint-disable-next-line no-template-curly-in-string -- a dictionary module's source, not a template
        "/* header */\nexport default {\n  'Save': 'Salva',\n  \"Hi {name}\": `Ciao {name}`,\n  [\"Long\"]: 'Una ' + 'frase',\n  nested: { title: 'Titolo' },\n  dynamic: `${x}`,\n  call: f(),\n  ...spread,\n}\n",
      ),
    ).toEqual({
      Save: 'Salva',
      'Hi {name}': 'Ciao {name}',
      Long: 'Una frase',
      'nested.title': 'Titolo',
    })
    expect(
      await read(
        "const translations = { Save: 'Salva' } as const\nexport default translations",
      ),
    ).toEqual({ Save: 'Salva' })
    expect(
      await read("module.exports = { Save: 'Salva' }", 'translations/it.cjs'),
    ).toEqual({ Save: 'Salva' })
    expect(
      await read("exports.default = ({ Save: 'Salva' })", 'translations/it.js'),
    ).toEqual({ Save: 'Salva' })
    expect(await read('export default 42')).toEqual({})
    expect(await read("export const x = { a: 'b' }")).toEqual({})
  })

  it('looks where `multilocale download` writes when no paths are set', () => {
    expect(downloadPaths({ format: 'esm', extension: 'ts' })).toEqual([
      'translations/%lang%.ts',
    ])
    expect(downloadPaths({ format: 'cjs' })).toEqual(['translations/%lang%.js'])
    expect(downloadPaths({ extension: 'json' })).toEqual([
      'translations/%lang%.json',
    ])
    expect(downloadPaths({ format: 'json' })).toEqual([
      'translations/%lang%.json',
    ])
    expect(downloadPaths({ format: 'swift' })).toEqual([
      '%lang%.lproj/Localizable.strings',
    ])
    expect(downloadPaths({ projectId: 'p', header: '/* x */' })).toBeNull()
    expect(downloadPaths(null)).toBeNull()
  })

  it('flattens nested JSON, arrays included', () => {
    expect(
      Object.fromEntries(
        flatten({ a: { b: 'c', d: [1, { e: 'f' }] }, empty: null }),
      ),
    ).toEqual({ 'a.b': 'c', 'a.d.0': '1', 'a.d.1.e': 'f', empty: '' })
  })

  it('reads .strings with comments and escapes', () => {
    expect(
      Object.fromEntries(
        parseStrings(
          '/* comment */\n// line\n"KEY" = "Value \\"q\\" \\n \\u00e9";\n"B" = "b";',
        ),
      ),
    ).toEqual({ KEY: 'Value "q" \n é', B: 'b' })
  })

  it('reads .po with contexts, plurals, multi-line strings and obsolete entries', () => {
    const { entries: po, language } = parsePo(`msgid ""
msgstr ""
"Language: pt_BR\\n"

#: file.py:1
msgid "Save"
msgstr "Salvar"

msgctxt "button"
msgid "Open"
msgstr ""

msgid "One file"
msgid_plural "%(n)d files"
msgstr[0] "Um arquivo"
msgstr[1] "%(n)d arquivos"

msgid ""
"Multi "
"line"
msgstr "Várias linhas"

#~ msgid "Gone"
#~ msgstr "Foi"
`)
    expect(language).toBe('pt_BR')
    expect(Object.fromEntries(po)).toEqual({
      Save: 'Salvar',
      'button\u0004Open': '',
      'One file': 'Um arquivo',
      'Multi line': 'Várias linhas',
    })
  })

  it('reads Laravel PHP arrays, nested and in the old syntax', () => {
    const php = parsePhpArray(`<?php
      return [
        'welcome' => 'Welcome, :name',
        'joined' => 'a' . 'b',
        'nested' => ['deep' => "Deep", 'list' => array('first', 'second')],
        'computed' => config('app.name'),
        42 => 'numeric',
      ];`)
    expect(Object.fromEntries(php)).toEqual({
      welcome: 'Welcome, :name',
      joined: 'ab',
      'nested.deep': 'Deep',
      'nested.list.0': 'first',
      'nested.list.1': 'second',
      computed: '',
      42: 'numeric',
    })
    expect(parsePhpArray('<?php echo 1;').size).toBe(0)
    expect(parsePhpArray('<?php return null;').size).toBe(0)
  })
})

describe('local references', () => {
  it('reads paths with %lang% and %ns%', async () => {
    const files = [
      write(
        'public/locales/en/app.json',
        JSON.stringify({ save: 'Save', nested: { title: 'Title' } }),
      ),
      write(
        'public/locales/en/emails.json',
        JSON.stringify({ subject: 'Subject' }),
      ),
      write(
        'public/locales/it/app.json',
        JSON.stringify({ save: 'Salva', nested: { title: '' } }),
      ),
      write('README.md', 'not a catalog'),
    ]
    const reference = await loadLocalReference({
      root,
      files,
      presets: presets('i18next'),
      patterns: ['public/locales/%lang%/%ns%.json'],
    })
    expect(reference.namespaced).toBe(true)
    expect(entries(reference, 'en')).toEqual({
      'app:save': 'Save',
      'app:nested.title': 'Title',
      'emails:subject': 'Subject',
    })
    expect(entries(reference, 'it')).toEqual({
      'app:save': 'Salva',
      'app:nested.title': null,
    })
  })

  it('finds each ecosystem catalog by convention', async () => {
    const files = [
      write(
        'app/src/main/res/values/strings.xml',
        '<resources><string name="title">Title</string><string name="brand" translatable="false">Brand</string><plurals name="items"><item quantity="one">%d item</item><item quantity="other">%d items</item></plurals><string-array name="choices"><item>A</item></string-array></resources>',
      ),
      write(
        'app/src/main/res/values-pt-rBR/strings.xml',
        '<resources><string name="title">Título</string></resources>',
      ),
      write(
        'app/src/main/res/values-night/colors.xml',
        '<resources><color name="x">#fff</color></resources>',
      ),
      write(
        'app/src/main/res/values-land/strings.xml',
        '<resources><string name="title">Landscape</string></resources>',
      ),
    ]
    const android = await loadLocalReference({
      root,
      files,
      presets: presets('android'),
    })
    expect(android.defaultLocale).toBe('en')
    expect(entries(android, 'en')).toEqual({
      title: 'Title',
      brand: 'Brand',
      items: '%d item | %d items',
      choices: 'A',
    })
    expect(android.locales.get('en').get('brand').untranslatable).toBe(true)
    expect(entries(android, 'pt-BR')).toEqual({ title: 'Título' })
    expect(android.locales.has('land')).toBe(false)
  })

  it('reads Apple catalogs: .strings per locale and String Catalogs', async () => {
    const files = [
      write('App/en.lproj/Localizable.strings', '"HELLO" = "Hello";'),
      write('App/it.lproj/Localizable.strings', '"HELLO" = "Ciao";'),
      write(
        'App/Localizable.xcstrings',
        JSON.stringify({
          sourceLanguage: 'en',
          strings: {
            'Catalog %@': {
              localizations: {
                en: {
                  stringUnit: { state: 'translated', value: 'Catalog %@' },
                },
                de: {
                  stringUnit: { state: 'translated', value: 'Katalog %@' },
                },
                fr: { stringUnit: { state: 'new', value: '' } },
              },
            },
            Plural: {
              localizations: {
                de: {
                  variations: {
                    plural: {
                      one: {
                        stringUnit: { state: 'translated', value: 'Eins' },
                      },
                    },
                  },
                },
                fr: {
                  variations: {
                    plural: {
                      one: { stringUnit: { state: 'new', value: '' } },
                    },
                  },
                },
              },
            },
            Brand: { shouldTranslate: false },
            Old: { extractionState: 'stale' },
          },
        }),
      ),
    ]
    const reference = await loadLocalReference({
      root,
      files,
      presets: presets('apple'),
    })
    expect(entries(reference, 'en')).toMatchObject({
      HELLO: 'Hello',
      'Catalog %@': 'Catalog %@',
      Plural: 'Plural',
      Brand: 'Brand',
    })
    expect(entries(reference, 'de')).toEqual({
      'Catalog %@': 'Katalog %@',
      Plural: '(variations)',
    })
    expect(entries(reference, 'fr')).toEqual({
      'Catalog %@': null,
      Plural: null,
    })
    expect(reference.locales.get('en').get('Old').stale).toBe(true)
  })

  it('reads gettext, Rails, Laravel and Flutter catalogs', async () => {
    const files = [
      write(
        'locale/it/LC_MESSAGES/django.po',
        'msgid "Save"\nmsgstr "Salva"\n',
      ),
      write('locale/en/LC_MESSAGES/django.po', 'msgid "Save"\nmsgstr ""\n'),
      write(
        'config/locales/en.yml',
        'en:\n  admin:\n    title: Admin\n    inbox:\n      one: "%{count} message"\n      other: "%{count} messages"\n',
      ),
      write(
        'config/locales/devise.it.yml',
        'it:\n  admin:\n    title: Amministrazione\n',
      ),
      write('lang/en/messages.php', "<?php return ['welcome' => 'Welcome'];"),
      write(
        'lang/es.json',
        JSON.stringify({ 'Save changes': 'Guardar cambios' }),
      ),
      write(
        'lib/l10n/app_en.arb',
        JSON.stringify({
          '@@locale': 'en',
          title: 'Title',
          '@title': { description: 'x' },
        }),
      ),
      write('lib/l10n/app_pt_BR.arb', JSON.stringify({ title: 'Título' })),
    ]
    const gettext = await loadLocalReference({
      root,
      files,
      presets: presets('gettext'),
      defaultLocale: 'en',
    })
    expect(entries(gettext, 'en')).toEqual({ Save: null })
    expect(entries(gettext, 'it')).toEqual({ Save: 'Salva' })
    const rails = await loadLocalReference({
      root,
      files,
      presets: presets('rails'),
    })
    expect(entries(rails, 'en')).toEqual({
      'admin.title': 'Admin',
      'admin.inbox.one': '%{count} message',
      'admin.inbox.other': '%{count} messages',
    })
    expect(entries(rails, 'it')).toEqual({ 'admin.title': 'Amministrazione' })
    const laravel = await loadLocalReference({
      root,
      files,
      presets: presets('laravel'),
    })
    expect(entries(laravel, 'en')).toEqual({ 'messages.welcome': 'Welcome' })
    expect(entries(laravel, 'es')).toEqual({
      'Save changes': 'Guardar cambios',
    })
    const flutter = await loadLocalReference({
      root,
      files,
      presets: presets('flutter'),
    })
    expect(entries(flutter, 'en')).toEqual({ title: 'Title' })
    expect(entries(flutter, 'pt-BR')).toEqual({ title: 'Título' })
  })

  it('returns null when nothing matches and names the file it cannot read', async () => {
    expect(
      await loadLocalReference({
        root,
        files: [write('a.txt', 'x')],
        presets: presets('i18next'),
        patterns: ['locales/%lang%.json'],
      }),
    ).toBeNull()
    const broken = write('locales/en.json', '{ not json')
    await expect(
      loadLocalReference({
        root,
        files: [broken],
        presets: presets('i18next'),
        patterns: ['locales/%lang%.json'],
      }),
    ).rejects.toThrow('Could not read locales/en.json')
  })
})

describe('published dictionaries', () => {
  const response = (body, ok = true, status = 200) => ({
    ok,
    status,
    json: async () => body,
  })

  it('reads the manifest and every language snapshot', async () => {
    const fetch = vi.fn(async url => {
      if (url.endsWith('/manifest.json')) {
        return response({
          revision: 7,
          build: 'b'.repeat(32),
          languages: ['en', 'pt_BR'],
        })
      }
      return response(
        url.includes(`${Buffer.from('en').toString('hex')}.json`)
          ? { Save: 'Save' }
          : { Save: 'Salvar' },
      )
    })
    const reference = await loadCdnReference({
      organizationId: 'org',
      project: 'app',
      fetch,
    })
    expect(reference).toMatchObject({
      source: 'cdn',
      revision: 7,
      defaultLocale: 'en',
    })
    expect(entries(reference, 'pt-BR')).toEqual({ Save: 'Salvar' })
    expect(fetch.mock.calls[1][0]).toContain(`/v7-${'b'.repeat(32)}/`)
  })

  it('fails clearly for a missing or deleted project', async () => {
    await expect(
      loadCdnReference({
        organizationId: 'org',
        project: 'nope',
        fetch: async () => response({}, false, 403),
        retryDelays: [0, 0, 0],
      }),
    ).rejects.toThrow('No published dictionaries for project "nope" (HTTP 403)')
    await expect(
      loadCdnReference({
        organizationId: 'org',
        project: 'old',
        fetch: async () => response({ deleted: true, languages: [] }),
      }),
    ).rejects.toThrow('Project "old" was deleted')
  })
})

describe('analysis', () => {
  const reference = (locales, extra = {}) => ({
    source: 'local',
    defaultLocale: 'en',
    namespaced: false,
    locales: new Map(
      Object.entries(locales).map(([locale, values]) => [
        locale,
        new Map(
          Object.entries(values).map(([key, value]) => [
            key,
            typeof value === 'object' && value
              ? value
              : { value, translated: Boolean(value) },
          ]),
        ),
      ]),
    ),
    ...extra,
  })
  const usage = (key, extra = {}) => ({
    key,
    preset: 'multilocale-react',
    file: 'a.js',
    line: 1,
    confidence: 'static',
    ...extra,
  })

  it('reports keys the source locale lacks, and locales that lack a translation', () => {
    const report = analyze({
      usages: [
        usage('Save'),
        usage('Save', { line: 2 }),
        usage('Gone'),
        usage('Half'),
        usage('%@ %@'),
        usage('Guess', { confidence: 'inferred' }),
      ],
      reference: reference({
        en: { Save: 'Save', Half: 'Half' },
        it: { Save: 'Salva', Half: '' },
        de: { Save: 'Speichern' },
      }),
    })
    expect(
      report.missing.map(item => [item.key, item.locations.length]),
    ).toEqual([
      ['Gone', 1],
      ['Guess', 1],
    ])
    expect(report.partial.map(item => [item.key, item.missingLocales])).toEqual(
      [['Half', ['de', 'it']]],
    )
    expect(report.keys).toBe(4)
    expect(
      analyze({
        usages: [usage('Guess', { confidence: 'inferred' })],
        reference: reference({ en: {} }),
        strict: true,
      }).missing,
    ).toEqual([])
  })

  it('checks plural forms per locale for suffix and dot styles', () => {
    expect([...pluralCategories('pl')].sort()).toEqual([
      'few',
      'many',
      'one',
      'other',
    ])
    expect(pluralCategories('not a locale!')).toEqual(['one', 'other'])
    const report = analyze({
      usages: [
        usage('items', { preset: 'i18next', plural: true }),
        usage('inbox', { preset: 'rails', plural: true }),
      ],
      reference: reference({
        en: {
          items_one: 'item',
          items_other: 'items',
          'inbox.one': 'message',
          'inbox.other': 'messages',
        },
        pl: {
          items_one: 'element',
          items_other: 'elementów',
          'inbox.one': 'a',
          'inbox.few': 'b',
          'inbox.many': 'c',
          'inbox.other': 'd',
        },
      }),
    })
    expect(report.missing).toEqual([])
    expect(report.partial.map(item => [item.key, item.pluralGaps])).toEqual([
      ['items', { pl: ['few', 'many'] }],
    ])
  })

  it('resolves namespaces, gettext contexts, alternatives and format patterns', () => {
    const namespaced = reference(
      { en: { 'app:save': 'Save', 'emails:subject': 'Subject' } },
      { namespaced: true },
    )
    expect(
      analyze({
        usages: [
          usage('save', { namespace: 'app' }),
          usage('subject'),
          usage('save', { namespace: 'other' }),
        ],
        reference: namespaced,
      }).missing.map(item => item.namespace),
    ).toEqual(['other'])
    const contexts = reference({ en: { 'button\u0004Open': '' } })
    expect(
      analyze({
        usages: [usage('Open', { preset: 'gettext', context: 'button' })],
        reference: contexts,
      }).missing,
    ).toEqual([])
    const plain = reference({
      en: { 'Hello %lld': 'Hello %lld', message: 'x' },
    })
    expect(
      analyze({
        usages: [
          usage('Hello %@', {
            preset: 'apple',
            formatPattern: '^Hello %(?:@|lld)$',
          }),
          usage('hash', { alternatives: ['message'] }),
        ],
        reference: plain,
      }).missing,
    ).toEqual([])
  })

  it('treats a group key as using its children, and implicit and optional keys as never missing', () => {
    const report = analyze({
      usages: [
        usage('editor'),
        usage('validation.required'),
        usage('labels', { optional: true }),
        usage('labels', { optional: true, line: 3 }),
      ],
      reference: reference({
        en: {
          'editor.bold': 'Bold',
          'editor.italic': 'Italic',
          unused: 'Unused',
          'status.active': 'Active',
          'validation.min': 'Min',
        },
      }),
      dynamic: [{ pattern: 'status.*' }, { pattern: '*' }],
      implicitKeys: ['validation.*'],
      unused: true,
    })
    expect(report.missing).toEqual([])
    expect(report.unused).toEqual(['unused'])
  })

  it('skips the partial check for untranslatable entries and groups usages', () => {
    const report = analyze({
      usages: [usage('Brand')],
      reference: reference({
        en: {
          Brand: { value: 'Brand', translated: true, untranslatable: true },
        },
        it: {},
      }),
      locales: ['it'],
    })
    expect(report.partial).toEqual([])
    const grouped = groupUsages([
      usage('A', { confidence: 'inferred', alternatives: ['x'] }),
      usage('A', { alternatives: ['x', 'y'], formatPattern: '^A$' }),
    ])
    expect(grouped[0]).toMatchObject({
      confidence: 'static',
      alternatives: ['x', 'y'],
      formatPattern: '^A$',
    })
  })
})
