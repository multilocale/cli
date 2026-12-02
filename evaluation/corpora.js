/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import path from 'node:path'

import yaml from 'js-yaml'
import xml2js from 'xml2js'

import { flatten, parsePhpArray, parsePo } from '../missing/references.js'

// Open-source codebases, each pinned to the commit the results in README.md
// were measured on, with the catalog that serves as ground truth. Strong
// oracles are written by the ecosystem's own extractor (formatjs extract,
// i18next-cli with removeUnusedKeys, lingui extract, Django's makemessages,
// Xcode); the others are maintained by hand and may hold dead keys.

const read = file => fs.readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file))

const PLURALS = ['zero', 'one', 'two', 'few', 'many', 'other']

// `inbox.one` + `inbox.other` is the plural key `inbox`, but only when every
// child of `inbox` is a plural category (`preferences.other` is a page).
function collapsePlurals(keys) {
  const children = new Map()
  for (const key of keys) {
    const base = key.slice(0, key.lastIndexOf('.'))
    if (!children.has(base)) children.set(base, [])
    children.get(base).push(key.slice(key.lastIndexOf('.') + 1))
  }
  const plural = base =>
    children.get(base)?.includes('other') &&
    children.get(base).every(child => PLURALS.includes(child))
  return new Set(
    [...keys].map(key => {
      const base = key.slice(0, key.lastIndexOf('.'))
      return PLURALS.includes(key.slice(key.lastIndexOf('.') + 1)) &&
        plural(base)
        ? base
        : key
    }),
  )
}

// i18n-tasks patterns: `*` any characters, `:` one segment, `{a,b}` either
function i18nTasksPattern(pattern) {
  const escaped = pattern.replace(/[.+^$()|[\]\\]/gu, match => `\\${match}`)
  const marked = escaped.replace(/:/gu, '\uE000').replace(/\*/gu, '\uE001')
  const grouped = marked.replace(
    /\{([^}]+)\}/gu,
    (match, body) => `(?:${body.split(',').join('|')})`,
  )
  return new RegExp(
    `^${grouped.replace(/\uE000/gu, '[^.]+').replace(/\uE001/gu, '.*')}$`,
    'u',
  )
}

export default [
  {
    name: 'mastodon-formatjs',
    repository: 'https://github.com/mastodon/mastodon',
    commit: '46fe6b9849684818cb7ef07aed6ebf0d58e4d551',
    sparse: ['app/', 'config/', 'lib/'],
    ecosystem: 'React + react-intl (FormatJS)',
    oracle:
      'app/javascript/mastodon/locales/en.json, written by formatjs extract and checked in CI',
    presets: ['formatjs'],
    include: ['app/javascript/**'],
    exclude: ['**/__tests__/**', '**/*.test.*', '**/*.stories.*'],
    oracleKeys: root =>
      new Set(
        Object.keys(json(`${root}/app/javascript/mastodon/locales/en.json`)),
      ),
  },
  {
    name: 'mastodon-rails',
    repository: 'https://github.com/mastodon/mastodon',
    commit: '46fe6b9849684818cb7ef07aed6ebf0d58e4d551',
    sparse: ['app/', 'config/', 'lib/'],
    ecosystem: 'Rails i18n (Ruby, HAML, ERB)',
    oracle:
      'config/locales/*en.yml; recall against the keys i18n-tasks does not ignore (CI runs i18n-tasks unused)',
    presets: ['rails'],
    include: ['app/**', 'lib/**', 'config/navigation.rb'],
    exclude: ['app/javascript/**'],
    oracleKeys: root => {
      const keys = new Set()
      for (const file of fs
        .readdirSync(`${root}/config/locales`)
        .filter(name => name === 'en.yml' || name.endsWith('.en.yml'))) {
        for (const [key] of flatten(
          yaml.load(read(`${root}/config/locales/${file}`)).en,
        )) {
          keys.add(key)
        }
      }
      const ignored = (
        yaml.load(read(`${root}/config/i18n-tasks.yml`)).ignore_unused || []
      ).map(i18nTasksPattern)
      const defined = collapsePlurals(keys)
      return {
        defined,
        used: new Set(
          [...defined].filter(
            key => !ignored.some(pattern => pattern.test(key)),
          ),
        ),
      }
    },
  },
  {
    name: 'icecubes-swiftui',
    repository: 'https://github.com/Dimillian/IceCubesApp',
    commit: '98098b9c4b5928f89f338203193c2bf40ab7f38c',
    ecosystem: 'SwiftUI',
    oracle:
      'Localizable.xcstrings, extracted by Xcode plus hand-added keys; stale entries excluded',
    presets: ['apple'],
    formatAware: true,
    oracleKeys: root => {
      const catalog = json(
        `${root}/IceCubesApp/Resources/Localization/Localizable.xcstrings`,
      )
      return new Set(
        Object.entries(catalog.strings)
          .filter(([, entry]) => entry.extractionState !== 'stale')
          .map(([key]) => key),
      )
    },
  },
  {
    name: 'netbox-django',
    repository: 'https://github.com/netbox-community/netbox',
    commit: 'cf6d3f0319fade2fa0f1c51155f1c11330e58ff3',
    sparse: ['netbox/'],
    ecosystem: 'Django (gettext in Python and templates)',
    oracle:
      'netbox/translations/en/LC_MESSAGES/django.po, written by makemessages',
    presets: ['gettext'],
    include: ['netbox/**'],
    exclude: ['**/tests/**', '**/migrations/**'],
    oracleKeys: root =>
      new Set(
        parsePo(
          read(`${root}/netbox/translations/en/LC_MESSAGES/django.po`),
        ).entries.keys(),
      ),
    normalize: usage =>
      usage.context ? `${usage.context}\u0004${usage.key}` : usage.key,
  },
  {
    name: 'rallly-i18next',
    repository: 'https://github.com/lukevella/rallly',
    commit: '5e8505eae260b8ca4a224e976f3e5308e9533c1b',
    sparse: ['apps/', 'packages/'],
    directory: 'apps/web',
    ecosystem: 'Next.js + react-i18next',
    oracle:
      'public/locales/en/app.json, written by i18next-cli with removeUnusedKeys',
    presets: ['i18next'],
    include: ['src/**'],
    exclude: ['**/*.test.*', '**/*.spec.*'],
    oracleKeys: root =>
      new Set(Object.keys(json(`${root}/public/locales/en/app.json`))),
  },
  {
    name: 'lingui-vite',
    repository: 'https://github.com/lingui/js-lingui',
    commit: 'bbaae0e8d3ea427f52970ab7d3891aecdac6aaad',
    sparse: ['examples/'],
    directory: 'examples/vite-project-react-swc',
    ecosystem: 'React + Lingui (source-message catalogs)',
    oracle: 'src/locales/en.po, written by lingui extract',
    presets: ['lingui'],
    oracleKeys: root =>
      new Set(parsePo(read(`${root}/src/locales/en.po`)).entries.keys()),
  },
  {
    name: 'next-intl-app-router',
    repository: 'https://github.com/amannn/next-intl',
    commit: 'cdb3d37d1c127496df2b35a52ba28b6f9f1cdfb4',
    sparse: ['examples/'],
    directory: 'examples/example-app-router',
    ecosystem: 'Next.js App Router + next-intl',
    oracle: 'messages/en.json (hand-maintained)',
    presets: ['next-intl'],
    exclude: ['**/*.spec.*', '**/*.test.*', 'tests/**'],
    oracleKeys: root =>
      new Set(flatten(json(`${root}/messages/en.json`)).keys()),
  },
  {
    name: 'uptime-kuma-vue',
    repository: 'https://github.com/louislam/uptime-kuma',
    commit: '02d50124a7973a764bd9a3a49dfc1a47a59cf456',
    sparse: ['src/', 'server/'],
    ecosystem: 'Vue 3 + vue-i18n',
    oracle: 'src/lang/en.json (hand-maintained)',
    presets: ['vue-i18n'],
    include: ['src/**'],
    oracleKeys: root =>
      new Set(flatten(json(`${root}/src/lang/en.json`)).keys()),
  },
  {
    name: 'gallery-flutter',
    repository: 'https://github.com/flutter/gallery',
    commit: 'd12640d4b08ee6e706fd8c64a83fba0620c9aa8d',
    sparse: ['lib/', 'l10n.yaml', 'pubspec.yaml'],
    ecosystem: 'Flutter gen-l10n',
    oracle: 'lib/l10n/intl_en.arb (hand-maintained template)',
    presets: ['flutter'],
    exclude: ['lib/l10n/**'],
    oracleKeys: root =>
      new Set(
        Object.keys(json(`${root}/lib/l10n/intl_en.arb`)).filter(
          key => !key.startsWith('@'),
        ),
      ),
  },
  {
    name: 'antennapod-android',
    repository: 'https://github.com/AntennaPod/AntennaPod',
    commit: '08107984b83fa0def9f6a1d2c244b1d9d1161322',
    ecosystem: 'Android (Java, Kotlin, resource XML)',
    oracle: 'res/values/*.xml of every module (hand-maintained)',
    presets: ['android'],
    oracleKeys: async (root, files) => {
      const keys = new Set()
      for (const file of files.filter(candidate =>
        /(?:^|\/)res\/values\/[^/]+\.xml$/u.test(candidate),
      )) {
        const resources =
          (await xml2js.parseStringPromise(read(path.join(root, file))))
            ?.resources ?? {}
        for (const kind of ['string', 'plurals', 'string-array']) {
          for (const node of resources[kind] || []) {
            if (node?.$?.name) keys.add(node.$.name)
          }
        }
      }
      return keys
    },
  },
  {
    name: 'bookstack-laravel',
    repository: 'https://github.com/BookStackApp/BookStack',
    commit: '0b6b667e0d84ebb3406de6de9fadbf4230c29c0b',
    sparse: ['app/', 'lang/', 'resources/', 'routes/'],
    ecosystem: 'Laravel (PHP + Blade)',
    oracle: 'lang/en/*.php (hand-maintained)',
    presets: ['laravel'],
    include: ['app/**', 'resources/**', 'routes/**'],
    oracleKeys: root => {
      const keys = new Set()
      for (const file of fs
        .readdirSync(`${root}/lang/en`)
        .filter(name => name.endsWith('.php'))) {
        for (const key of parsePhpArray(
          read(`${root}/lang/en/${file}`),
        ).keys()) {
          keys.add(`${path.basename(file, '.php')}.${key}`)
        }
      }
      return keys
    },
  },
]
