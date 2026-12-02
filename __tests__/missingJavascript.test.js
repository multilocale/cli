/* Copyright 2013 - 2026 Waiterio LLC */

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { describe, expect, it } from 'vitest'

import {
  calleePath,
  extractExpression,
  extractJavascript,
  formatjsMessageId,
  linguiMessageId,
  matchesCallee,
  scriptBlocks,
} from '../missing/extractJavascript.js'
import { configurePresets } from '../missing/presets.js'

const presets = (...names) =>
  configurePresets(names, { root: '/tmp', files: [], config: null })

async function extract(source, names, { file = 'App.jsx', options } = {}) {
  const configured = presets(...names).map(preset => ({
    ...preset,
    ...options,
  }))
  return extractJavascript({ file, source, presets: configured })
}

async function keys(source, ...names) {
  const { usages } = await extract(source, names)
  return usages.map(usage =>
    usage.namespace ? `${usage.namespace}:${usage.key}` : usage.key,
  )
}

describe('callee paths', () => {
  it('names callees through members, calls and wrappers', async () => {
    const { parseSync } = await import('oxc-parser')
    const callee = source => {
      const { expression } = parseSync('a.ts', source, { lang: 'ts' }).program
        .body[0]
      return calleePath(
        (expression.type === 'ChainExpression'
          ? expression.expression
          : expression
        ).callee,
      )
    }
    expect(callee('t("a")')).toBe('t')
    expect(callee('this.props.t("a")')).toBe('this.props.t')
    expect(callee('getTranslation(lang).t("a")')).toBe('getTranslation().t')
    expect(callee('(foo as any).t("a")')).toBe('foo.t')
    expect(callee('items[0].t("a")')).toBe('*.t')
    expect(callee('x!.t?.("a")')).toBe('x.t')
  })

  it('matches exact names, dotted suffixes and wildcards', () => {
    expect(matchesCallee('t', ['t'])).toBe(true)
    expect(matchesCallee('foo.t', ['t'])).toBe(false)
    expect(matchesCallee('this.props.i18n.t', ['i18n.t'])).toBe(true)
    expect(matchesCallee('anything.t', ['*.t'])).toBe(true)
    expect(matchesCallee(null, ['t'])).toBe(false)
  })
})

describe('@multilocale/react', () => {
  it('reads literal keys, values, fallbacks and the non-React translator', async () => {
    const source = `
      import { useTranslation, getTranslation } from '@multilocale/react/index.jsx'
      export default function Page() {
        const { t } = useTranslation()
        const invoice = getTranslation('it').t('Invoice')
        return <p title={t('Save')}>{t('{count} appointments', { count: 2 })}{t('__brand__', 'DodoDentist')}{translate(\`Plain\`)}</p>
      }`
    expect(await keys(source, 'multilocale-react')).toEqual([
      'Invoice',
      'Save',
      '{count} appointments',
      '__brand__',
      'Plain',
    ])
    // the fallback a missing key renders is the English to translate
    const { usages } = await extract(source, ['multilocale-react'])
    expect(usages.find(usage => usage.key === '__brand__').defaultMessage).toBe(
      'DodoDentist',
    )
    expect(
      usages.find(usage => usage.key === '{count} appointments')
        .defaultMessage ?? null,
    ).toBeNull()
  })

  it('never takes a language for a key, nor its holder for a translator', async () => {
    const source = `
      import translate from './translate.js'
      export function createTranslator(language) {
        return key => translate(language, key)
      }
      export const money = (amount, language) => format(language || 'en')
      const t = createTranslator('en')
      translate(user.locale, 'Hello')
      t('Real key')`
    const { usages, wrappers } = await extract(source, ['multilocale-react'])
    expect(usages.map(usage => usage.key)).toEqual(['Real key'])
    expect(wrappers).toEqual([])
  })

  it('resolves constants, ternaries, concatenation and iteration', async () => {
    const source = `
      const HEADLINE = 'Multi-language website'
      const LABELS = { crown: 'Crown', root: 'Root' }
      const FEATURES = [['One page', 'Every locale'], ['Synced', 'By the CLI']]
      const OPTIONS = [{ label: 'Whole tooth' }, { label: 'Crown / cap' }]
      export function Page({ t, flag, region }) {
        return [
          t(HEADLINE),
          t(flag ? 'On' : 'Off'),
          t('Hello, ' + 'world'),
          t(LABELS[region]),
          ...FEATURES.map(([title, description]) => t(title) + t(description)),
          ...OPTIONS.map(option => t(option.label)),
          ...OPTIONS.map(({ label }) => t(label)),
        ]
      }`
    const { usages } = await extract(source, ['multilocale-react'])
    const byKey = Object.fromEntries(
      usages.map(usage => [usage.key, usage.confidence]),
    )
    expect(byKey).toMatchObject({
      'Multi-language website': 'static',
      On: 'static',
      Off: 'static',
      'Hello, world': 'static',
      Crown: 'inferred',
      Root: 'inferred',
      'One page': 'inferred',
      'Every locale': 'inferred',
      'Whole tooth': 'inferred',
      'Crown / cap': 'inferred',
    })
  })

  it('guesses property reads from same-file data and labels the guess', async () => {
    const source = `
      const CHARTING = [{ key: 'whole', label: 'Whole tooth' }]
      export const Picker = ({ t, option }) => <span>{t(option.label)}</span>`
    const { usages, dynamic } = await extract(source, ['multilocale-react'])
    expect(usages).toEqual([
      expect.objectContaining({ key: 'Whole tooth', confidence: 'inferred' }),
    ])
    expect(dynamic).toEqual([])
  })

  it('reports runtime keys as dynamic, with an outline when there is one', async () => {
    const source = `
      export function Page({ t, status, error, value }) {
        t(\`status.\${status}\`)
        t('prefix.' + status)
        t(error)
        t(value.toString())
        t()
      }`
    const { usages, dynamic } = await extract(source, ['multilocale-react'])
    expect(usages).toEqual([])
    expect(dynamic.map(site => [site.pattern, site.reason])).toEqual([
      ['status.*', 'key computed at runtime'],
      ['prefix.*', 'key computed at runtime'],
      [null, 'error object'],
      [null, 'key computed at runtime'],
    ])
  })

  it('treats a parameter as shadowing a module constant', async () => {
    const source = `
      const title = 'Module title'
      export const Row = ({ t, title }) => t(title)
      export const Other = (t, label = 'x') => t(label)`
    const { usages, dynamic } = await extract(source, ['multilocale-react'])
    expect(usages).toEqual([])
    expect(dynamic).toHaveLength(2)
  })

  it('records values assigned later as inferred candidates', async () => {
    const source = `
      export function Dialog({ t, edit }) {
        let name = 'New maintenance'
        if (edit) name = 'Edit maintenance'
        return t(name)
      }`
    const { usages, dynamic } = await extract(source, ['multilocale-react'])
    expect(usages.map(usage => [usage.key, usage.confidence])).toEqual([
      ['New maintenance', 'inferred'],
      ['Edit maintenance', 'inferred'],
    ])
    expect(dynamic).toHaveLength(1)
  })

  it('learns wrappers that hand a parameter to the translator', async () => {
    const { wrappers } = await extract(
      `export default {
         methods: { toastError(message) { toast(this.$t(message)) } },
       }
       export function notify(key) { return t(key) }`,
      ['vue-i18n'],
    )
    expect(
      wrappers.map(wrapper => [wrapper.name, wrapper.kind, wrapper.position]),
    ).toEqual([
      ['toastError', 'method', 0],
      ['notify', 'function', 0],
    ])
  })

  it('reports parse failures without throwing', async () => {
    const result = await extract('export default <', ['multilocale-react'])
    expect(result.errors[0]).toMatch(/^App\.jsx: /u)
  })
})

describe('i18next', () => {
  it('applies namespaces, key prefixes, plurals, context and defaults', async () => {
    const source = `
      import { useTranslation, Trans } from 'react-i18next'
      export function Checkout({ count }) {
        const { t } = useTranslation('checkout', { keyPrefix: 'cart' })
        const [t2] = useTranslation(['common', 'other'])
        const translation = useTranslation()
        return [
          t('title'),
          t2('save'),
          translation.t('plain'),
          t('items', { count }),
          t('friend', { context: 'female' }),
          t('save', { ns: 'forms', defaultValue: 'Save' }),
          t('Hello', 'Hello there'),
          i18next.t('common:ok'),
        ]
      }`
    const { usages } = await extract(source, ['i18next'])
    expect(
      usages.map(usage => [
        usage.namespace,
        usage.key,
        usage.plural,
        usage.defaultMessage,
      ]),
    ).toEqual([
      ['checkout', 'cart.title', false, null],
      ['common', 'save', false, null],
      [null, 'plain', false, null],
      ['checkout', 'cart.items', true, null],
      ['checkout', 'cart.friend_female', false, null],
      ['forms', 'cart.save', false, 'Save'],
      ['checkout', 'cart.Hello', false, 'Hello there'],
      ['common', 'ok', false, null],
    ])
  })

  it('accepts either key of a fallback chain', async () => {
    const { usages } = await extract("t(['error.payment', 'error.generic'])", [
      'i18next',
    ])
    expect(usages).toEqual([
      expect.objectContaining({
        key: 'error.payment',
        alternatives: ['error.generic'],
      }),
    ])
  })

  it('keeps the unsplit key of a natural-language key with a colon', async () => {
    const { usages } = await extract("t('Note: this cannot be undone')", [
      'i18next',
    ])
    expect(usages[0]).toMatchObject({
      namespace: 'Note',
      key: ' this cannot be undone',
      alternatives: ['Note: this cannot be undone'],
    })
  })

  it('reads <Trans> keys, defaults and children the way react-i18next does', async () => {
    const source = `
      import { Trans, useTranslation } from 'react-i18next'
      export function Page({ name, count }) {
        const { t } = useTranslation('app')
        return <>
          <Trans i18nKey="welcome" defaults="Welcome, <b>{{name}}</b>" values={{ name }} />
          <Trans i18nKey="common:legal" />
          <Trans t={t} i18nKey="greeting" count={count} />
          <Trans>Hello <Link to="/me">{{ name }}</Link>, you have <strong>news</strong>.<br />{'Bye'} {name}</Trans>
          <Trans i18nKey={dynamicKey} />
          <Trans />
        </>
      }`
    const { usages, dynamic } = await extract(source, ['i18next'])
    expect(
      usages.map(usage => [
        usage.namespace,
        usage.key,
        usage.defaultMessage,
        usage.plural,
      ]),
    ).toEqual([
      [null, 'welcome', 'Welcome, <b>{{name}}</b>', false],
      ['common', 'legal', null, false],
      ['app', 'greeting', null, true],
      [
        null,
        'Hello <1>{{name}}</1>, you have <strong>news</strong>.<br/>Bye {{name}}',
        'Hello <1>{{name}}</1>, you have <strong>news</strong>.<br/>Bye {{name}}',
        false,
      ],
    ])
    expect(dynamic.map(site => site.reason)).toEqual([
      'key computed at runtime',
      'component without a static key',
    ])
  })

  it('reads translators from getFixedT and from props', async () => {
    const source = `
      export async function loader(request) {
        const t = await i18next.getFixedT(request, 'emails', 'welcome')
        return [t('subject'), props.t('raw')]
      }`
    expect(await keys(source, 'i18next')).toEqual([
      'emails:welcome.subject',
      'raw',
    ])
  })

  it('leaves a namespace-free configuration alone', async () => {
    const { usages } = await extract("t('a:b.c')", ['i18next'], {
      options: { namespaceSeparator: null },
    })
    expect(usages[0]).toMatchObject({ namespace: null, key: 'a:b.c' })
  })
})

describe('next-intl', () => {
  it('prefixes keys with the translator namespace, server and client', async () => {
    const source = `
      import { getTranslations } from 'next-intl/server'
      import { useTranslations } from 'next-intl'
      export async function Page() {
        const t = await getTranslations({ locale: 'en', namespace: 'IndexPage' })
        const plain = await getTranslations()
        return [t('title'), plain('Welcome to Next.js!'), t.rich('terms', {}), t.has('promo')]
      }
      export function Nav() {
        const t = useTranslations('Navigation')
        return t.markup('home') + t.raw('about')
      }
      export const Orphan = ({ t }) => t('ignored')`
    expect(await keys(source, 'next-intl')).toEqual([
      'IndexPage.title',
      'Welcome to Next.js!',
      'IndexPage.terms',
      'Navigation.home',
      'Navigation.about',
    ])
  })
})

describe('lingui', () => {
  it('reads explicit ids and generates the ids lingui generates', async () => {
    const source = `
      import { Trans, Plural, useLingui } from '@lingui/react/macro'
      import { msg, plural } from '@lingui/core/macro'
      export function Page({ name, count, user }) {
        const { t, _ } = useLingui()
        const label = msg\`Whole tooth\`
        return <>
          <Trans id="pricing.title">Pricing that stays out of the way</Trans>
          <Trans>Hello {name}, see <a href="/x">your <b>{user.name}</b> page</a><br /></Trans>
          <Trans context="direction">right</Trans>
          <Plural value={count} one="# book" other="# books" _0="no books" />
          {t\`Welcome \${name}\`}
          {t({ id: 'menu.open', message: 'Open' })}
          {t({ message: 'Close' })}
          {_({ id: 'menu.save', message: 'Save' })}
          {_('menu.quit')}
          {_(label)}
          {plural(count, { one: '# file', other: '# files' })}
          {i18n._('runtime.id')}
          {i18n._({ id: 'runtime.descriptor' })}
          {msg({ id: 'descriptor.id' })}
          {t({})}
        </>
      }`
    const { usages, dynamic } = await extract(source, ['lingui'])
    const summary = usages.map(usage => [
      usage.key,
      usage.defaultMessage ?? null,
    ])
    expect(summary).toEqual([
      [linguiMessageId('Whole tooth'), 'Whole tooth'],
      ['pricing.title', 'Pricing that stays out of the way'],
      [
        linguiMessageId('Hello {name}, see <0>your <1>{0}</1> page</0><2/>'),
        'Hello {name}, see <0>your <1>{0}</1> page</0><2/>',
      ],
      [linguiMessageId('right', 'direction'), 'right'],
      [
        linguiMessageId(
          '{count, plural, one {# book} other {# books} =0 {no books}}',
        ),
        '{count, plural, one {# book} other {# books} =0 {no books}}',
      ],
      [linguiMessageId('Welcome {name}'), 'Welcome {name}'],
      ['menu.open', 'Open'],
      [linguiMessageId('Close'), 'Close'],
      ['menu.save', 'Save'],
      ['menu.quit', null],
      [
        linguiMessageId('{count, plural, one {# file} other {# files}}'),
        '{count, plural, one {# file} other {# files}}',
      ],
      ['runtime.id', null],
      ['runtime.descriptor', null],
      ['descriptor.id', null],
    ])
    expect(usages[2].alternatives).toEqual([
      'Hello {name}, see <0>your <1>{0}</1> page</0><2/>',
    ])
    expect(dynamic.map(site => site.reason)).toEqual([
      'descriptor without a static id or message',
    ])
  })

  it('hashes like @lingui/message-utils', () => {
    expect(linguiMessageId('Hello')).toMatch(/^[\w+/]{6}$/u)
    expect(linguiMessageId('Hello')).not.toBe(
      linguiMessageId('Hello', 'context'),
    )
  })

  it('ignores a tagged t imported from another i18n library', async () => {
    const { usages } = await extract("import { t } from 'i18next'\nt`x`", [
      'lingui',
    ])
    expect(usages).toEqual([])
  })
})

describe('formatjs', () => {
  it('reads descriptors from components, collections and inline calls', async () => {
    const source = `
      import { FormattedMessage, defineMessages, defineMessage, useIntl } from 'react-intl'
      const messages = defineMessages({
        save: { id: 'compose.save', defaultMessage: 'Save', description: 'Button' },
        hashed: { defaultMessage: 'No id' },
        broken: { description: 'nothing static' },
      })
      const single = defineMessage({ id: 'single', defaultMessage: 'One' })
      export function Compose() {
        const intl = useIntl()
        const { formatMessage } = intl
        return <>
          <FormattedMessage id="compose.title" defaultMessage="Compose" description="Header" />
          <FormattedMessage defaultMessage="Anonymous" />
          <FormattedMessage {...messages.save} />
          {intl.formatMessage({ id: 'compose.inline', defaultMessage: 'Inline' })}
          {intl.formatMessage(messages.save)}
          {formatMessage({ id: 'compose.destructured' })}
        </>
      }`
    const { usages, dynamic } = await extract(source, ['formatjs'])
    expect(usages.map(usage => usage.key)).toEqual([
      'compose.save',
      formatjsMessageId('No id'),
      'single',
      'compose.title',
      formatjsMessageId('Anonymous'),
      'compose.inline',
      'compose.destructured',
    ])
    expect(dynamic.map(site => site.reason)).toEqual([
      'descriptor without a static id',
      'component without a static key',
    ])
  })

  it('hashes like formatjs extract with and without a description', () => {
    expect(formatjsMessageId('Save')).toHaveLength(6)
    expect(formatjsMessageId('Save', 'Button')).not.toBe(
      formatjsMessageId('Save'),
    )
    expect(formatjsMessageId('Save', { context: 'x' })).toHaveLength(6)
  })
})

describe('vue-i18n', () => {
  it('reads script translators, ignores existence checks and counts plurals', async () => {
    const source = `
      import { useI18n } from 'vue-i18n'
      export default {
        setup() {
          const { t } = useI18n()
          const i18n = useI18n()
          return { title: t('page.title'), apples: t('apples', 2), named: t('greeting', { name: 'Ada' }), other: i18n.t('other') }
        },
        methods: { check() { return this.$te('maybe') && this.$t('certain') + i18n.global.t('global') } },
      }`
    const { usages } = await extract(source, ['vue-i18n'], { file: 'Page.vue' })
    expect(usages.map(usage => [usage.key, usage.plural])).toEqual([
      ['page.title', false],
      ['apples', true],
      ['greeting', false],
      ['other', false],
      ['certain', false],
      ['global', false],
    ])
  })

  it('finds script blocks with their language and starting line', () => {
    const blocks = scriptBlocks(
      '<template>\n<p/>\n</template>\n<script setup lang="ts">\nconst a = 1\n</script>\n<script lang="tsx">\n</script>',
    )
    expect(blocks.map(block => [block.lang, block.lineOffset])).toEqual([
      ['ts', 3],
      ['tsx', 6],
    ])
  })

  it('extracts a lone template expression', async () => {
    const result = await extractExpression({
      file: 'A.vue',
      expression: "$t('hello')",
      presets: presets('vue-i18n'),
      lineOffset: 9,
    })
    expect(result.usages).toEqual([
      expect.objectContaining({ key: 'hello', line: 10 }),
    ])
  })
})

describe('preset boundaries', () => {
  it('keeps a library-imported useTranslation away from another preset, but not a local wrapper', async () => {
    const source = `
      import { useTranslation } from 'react-i18next'
      import { Trans } from '@/i18n/client'
      export function A() {
        const { t } = useTranslation('ns')
        return <Trans i18nKey="wrapped" />
      }`
    const { usages } = await extract(source, ['multilocale-react', 'i18next'])
    expect(
      usages.map(usage => [usage.preset, usage.namespace, usage.key]),
    ).toEqual([[`i18next`, null, 'wrapped']])
  })

  it('ignores names from libraries no preset owns', async () => {
    const { usages } = await extract(
      "import { useTranslation } from 'next-intl'\nconst { t } = useTranslation()\nt('x')",
      ['i18next'],
    )
    expect(usages.map(usage => usage.namespace)).toEqual([null])
  })
})
