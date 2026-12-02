/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  extractJavascript,
  linguiMessageId,
} from '../missing/extractJavascript.js'
import { configurePresets } from '../missing/presets.js'
import { loadLocalReference } from '../missing/references.js'
import { resolveImport } from '../missing/resolveImports.js'
import scan from '../missing/scan.js'
import {
  cleanJsxText,
  createLocator,
  decodeEntities,
  escapeRegExp,
} from '../missing/text.js'

let root
const write = (file, content = '') => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), content)
  return file
}
const extract = (source, names, file = 'a.tsx') =>
  extractJavascript({
    file,
    source,
    presets: configurePresets(names, { root: '/tmp', files: [], config: null }),
  })

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'multilocale-missing-edges-')),
  )
})
afterEach(() => {
  fs.rmSync(root, { force: true, recursive: true })
})

describe('text helpers', () => {
  it('decodes numeric, hexadecimal, named and unknown references', () => {
    expect(decodeEntities('&#65;&#x1F600;&nbsp;&mdash;&bogus;')).toBe(
      'A😀 —&bogus;',
    )
    expect(cleanJsxText('\n   Hello\n\t  world  \n\n  ')).toBe('Hello world')
    expect(cleanJsxText('   ')).toBe('   ')
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c')
  })

  it('locates offsets on every line, with an offset of lines', () => {
    const locate = createLocator('ab\ncd\nef', 10)
    expect([locate(0), locate(3), locate(7)]).toEqual([
      { line: 11, column: 1 },
      { line: 12, column: 1 },
      { line: 13, column: 2 },
    ])
  })
})

describe('JavaScript edge syntax', () => {
  it('resolves logical defaults, template constants and partly known expressions', async () => {
    const source = `
      const PREFIX = 'page'
      const FROZEN = Object.freeze({ a: 'Frozen A' })
      const PICK = flag ? 'Picked yes' : 'Picked no'
      export function P({ t, x, flag, map }) {
        return [
          t(x || 'Default label'),
          t(\`\${PREFIX}.title\`),
          t(FROZEN.a),
          t(PICK),
          t(flag ? 'Known' : x),
          t(x + '.suffix'),
          t('prefix.' + x + '.suffix'),
          t(x + y),
          t(map['literal']),
          t(['first', x]),
          t(-1),
        ]
      }`
    const { usages, dynamic } = await extract(source, ['i18next'])
    expect(usages.map(usage => usage.key)).toEqual([
      'Default label',
      'page.title',
      'Frozen A',
      'Picked yes',
      'Picked no',
      'Known',
      'first',
    ])
    expect(dynamic.map(site => site.pattern)).toEqual([
      null,
      null,
      '*.suffix',
      'prefix.*.suffix',
      '*',
      null,
      null,
    ])
  })

  it('serializes lingui choices, positional values and nested elements', async () => {
    const source = `
      import { Trans, Select, SelectOrdinal } from '@lingui/react/macro'
      import { t, selectOrdinal, select } from '@lingui/core/macro'
      export const A = ({ gender, place, count, user, first }) => <>
        <Select value={gender} male="He" female="She" other="They" />
        <SelectOrdinal value={place} one="#st" other="#th" />
        <Trans>Hi {user.name}, {first}{\`tpl \${gender}\`}<b>{<i>deep</i>}</b>{'text'}{/* comment */}<></></Trans>
        {t\`Rank \${selectOrdinal(place, { one: '#st', other: '#th' })} of \${count + 1}\`}
        {select(gender, { male: 'him', other: 'them' })}
      </>`
    const { usages } = await extract(source, ['lingui'])
    expect(usages.map(usage => usage.defaultMessage)).toEqual([
      '{gender, select, male {He} female {She} other {They}}',
      '{place, selectordinal, one {#st} other {#th}}',
      'Hi {0}, {first}tpl {gender}<0><1>deep</1></0>text',
      'Rank {place, selectordinal, one {#st} other {#th}} of {0}',
      '{gender, select, male {him} other {them}}',
    ])
    expect(usages[0].key).toBe(
      linguiMessageId('{gender, select, male {He} female {She} other {They}}'),
    )
  })

  it('handles formatjs spreads, descriptor collections and template messages', async () => {
    const source = `
      import { defineMessages, FormattedMessage } from 'react-intl'
      const base = { id: 'base' }
      const messages = defineMessages({ ...base, title: { id: 'title', defaultMessage: \`Title\` }, 'quoted-key': { id: 'quoted' } })
      export const C = () => <FormattedMessage id={'expression.id'} />`
    const { usages } = await extract(source, ['formatjs'])
    expect(usages.map(usage => usage.key)).toEqual([
      'title',
      'quoted',
      'expression.id',
    ])
  })

  it('names JSX member and namespaced elements without matching them', async () => {
    const { usages } = await extract(
      'const a = <><ui.Trans i18nKey="x" /><svg:Trans i18nKey="y" /><Trans i18nKey="z" /></>',
      ['i18next'],
    )
    expect(usages.map(usage => usage.key)).toEqual(['z'])
  })

  it('binds translators from array patterns and objects, and ignores unknown factories', async () => {
    const source = `
      export function A() {
        const [translate] = useTranslation('ns')
        const { t: renamed, i18n } = useTranslation('other')
        const { ...rest } = useTranslation()
        const nothing = somethingElse()
        return [translate('a'), renamed('b'), rest.t('c')]
      }`
    const { usages } = await extract(source, ['i18next'])
    expect(usages.map(usage => `${usage.namespace}:${usage.key}`)).toEqual([
      'ns:a',
      'other:b',
    ])
  })

  it('reads vue plural counts from variables but not from locale strings', async () => {
    const { usages } = await extract(
      "t('apples', count); t('pears', 'en'); t('plums', -1)",
      ['vue-i18n'],
      'a.js',
    )
    expect(usages.map(usage => [usage.key, usage.plural])).toEqual([
      ['apples', true],
      ['pears', false],
      ['plums', true],
    ])
  })
})

describe('import resolution edges', () => {
  it('reads string, array, conditional and root-level exports', () => {
    const link = (name, target) => {
      fs.mkdirSync(path.dirname(path.join(root, 'app/node_modules', name)), {
        recursive: true,
      })
      fs.symlinkSync(
        path.join(root, target),
        path.join(root, 'app/node_modules', name),
      )
    }
    write('pkgs/a/package.json', JSON.stringify({ exports: './main.js' }))
    write('pkgs/a/main.js')
    write(
      'pkgs/b/package.json',
      JSON.stringify({ exports: { node: './node.js', default: './b.js' } }),
    )
    write('pkgs/b/b.js')
    write(
      'pkgs/c/package.json',
      JSON.stringify({
        exports: {
          '.': [{ import: './c.js' }, './fallback.js'],
          './x/*.js': './src/*.js',
        },
      }),
    )
    write('pkgs/c/c.js')
    write('pkgs/c/src/y.js')
    write('pkgs/d/index.js')
    write(
      'pkgs/e/package.json',
      JSON.stringify({ exports: { './only': './only.js' } }),
    )
    write('pkgs/e/only.js')
    for (const name of ['a', 'b', 'c', 'd', 'e']) link(name, `pkgs/${name}`)
    const from = path.join(root, 'app/index.js')
    expect(resolveImport('a', from, root)).toBe(
      path.join(root, 'pkgs/a/main.js'),
    )
    expect(resolveImport('a/other', from, root)).toBeNull()
    expect(resolveImport('b', from, root)).toBe(path.join(root, 'pkgs/b/b.js'))
    expect(resolveImport('b/deep', from, root)).toBeNull()
    expect(resolveImport('c', from, root)).toBe(path.join(root, 'pkgs/c/c.js'))
    expect(resolveImport('c/x/y.js', from, root)).toBe(
      path.join(root, 'pkgs/c/src/y.js'),
    )
    expect(resolveImport('d', from, root)).toBe(
      path.join(root, 'pkgs/d/index.js'),
    )
    expect(resolveImport('e/only', from, root)).toBe(
      path.join(root, 'pkgs/e/only.js'),
    )
    // exports without '.' leave the bare package unresolvable, like Node
    expect(resolveImport('e', from, root)).toBeNull()
    fs.symlinkSync(
      '/nonexistent/target',
      path.join(root, 'app/node_modules/dangling'),
    )
    expect(resolveImport('dangling', from, root)).toBeNull()
  })
})

describe('mixed codebases', () => {
  it('routes every file kind to its extractor and skips what is out of scope', async () => {
    write(
      'package.json',
      JSON.stringify({ dependencies: { 'svelte-i18n': '1', i18next: '1' } }),
    )
    write(
      'src/Page.svelte',
      "<script>\nimport { t } from 'i18next'\nt('svelte.key')\n</script>",
    )
    write('Gemfile', "gem 'rails'")
    write('app/views/home/index.html.erb', "<%= t('.title') %>")
    write('app/views/home/show.html.haml', "%h1= t('.show')")
    write(
      'composer.json',
      JSON.stringify({ require: { 'laravel/framework': '1' } }),
    )
    write('resources/views/page.blade.php', "{{ __('Blade key') }}")
    write('app/Http/Controller.php', "<?php __('Php key');")
    write('manage.py')
    write('core/views.py', "_('Python key')")
    write('core/templates/core/page.html', '{% trans "Template key" %}')
    write('core/static/notes.html', '{% trans "Not a template dir" %}')
    write(
      'android/app/src/main/AndroidManifest.xml',
      '<application android:label="@string/app_name"/>',
    )
    write(
      'android/app/src/main/res/layout/main.xml',
      '<TextView android:text="@string/layout_text"/>',
    )
    write(
      'android/app/build/intermediates/merged.xml',
      '<x android:text="@string/build_output"/>',
    )
    write(
      'android/config/notes.xml',
      '<x android:text="@string/not_a_resource"/>',
    )
    write('CHANGELOG.md', "{{ __('Changelog key') }}")
    const result = await scan({
      root,
      presets: ['i18next', 'rails', 'laravel', 'gettext', 'android'],
    })
    expect(result.usages.map(usage => usage.key).sort()).toEqual([
      'Blade key',
      'Php key',
      'Python key',
      'Template key',
      'app_name',
      'home.index.title',
      'home.show.show',
      'layout_text',
      'svelte.key',
    ])
  })

  it('reads catalogs of every remaining kind', async () => {
    const files = [
      write('locale/messages.pot', 'msgid "Template"\nmsgstr ""\n'),
      write(
        'po/fr.po',
        'msgid ""\nmsgstr "Language: fr\\n"\n\nmsgid "Bonjour"\nmsgstr "Bonjour"\n',
      ),
      write('i18n/pt_BR.json', JSON.stringify({ hello: 'Olá' })),
      write('i18n/notes.json', JSON.stringify({ x: 'y' })),
      write(
        'strings/strings.arb',
        JSON.stringify({ '@@locale': 'de', title: 'Titel' }),
      ),
      write('strings/app_it.arb', JSON.stringify({ title: 'Titolo' })),
    ]
    const po = await loadLocalReference({
      root,
      files,
      presets: [],
      patterns: ['locale/*.pot', 'po/*.po'],
      defaultLocale: 'en',
    })
    expect([...po.locales.keys()].sort()).toEqual(['en', 'fr'])
    const json = await loadLocalReference({
      root,
      files,
      presets: [],
      patterns: ['i18n/%lang%.json'],
    })
    expect([...json.locales.keys()]).toEqual(['pt-BR'])
    const arb = await loadLocalReference({
      root,
      files,
      presets: [],
      patterns: ['strings/*.arb'],
    })
    expect([...arb.locales.keys()].sort()).toEqual(['de', 'it'])
    expect(arb.defaultLocale).toBe('de')
  })
})
