/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import path from 'node:path'

import {
  arrayLiteral,
  labelled,
  literalOf,
  railsLazyPrefix,
} from './extractTokens.js'

export const JAVASCRIPT_EXTENSIONS = [
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
]

const onAnyObject = names => [...names, ...names.map(name => `*.${name}`)]

const SWIFTUI_VIEWS = [
  'Button',
  'ColorPicker',
  'ContentUnavailableView',
  'ControlGroup',
  'DatePicker',
  'DisclosureGroup',
  'GroupBox',
  'Label',
  'LabeledContent',
  'Link',
  'LocalizedStringKey',
  'LocalizedStringResource',
  'Menu',
  'NavigationLink',
  'Picker',
  'ProgressView',
  'SecureField',
  'Section',
  'ShareLink',
  'Stepper',
  'Tab',
  'Text',
  'TextField',
  'Toggle',
]
const SWIFTUI_MODIFIERS = [
  'accessibilityHint',
  'accessibilityLabel',
  'accessibilityValue',
  'alert',
  'badge',
  'confirmationDialog',
  'help',
  'navigationBarTitle',
  'navigationSubtitle',
  'navigationTitle',
]

// Rails resolves `scope:` and the lazy `.key` before looking a key up.
function railsUsage(usage, { args, file, token, extractor }) {
  let { key } = usage
  const scope = labelled(args, 'scope')
  if (scope) {
    const items = arrayLiteral(scope.tokens) ?? [
      literalOf(scope.tokens, 'ruby'),
    ]
    if (items.some(item => item === null)) {
      extractor.addDynamic(token, null, 'scope computed at runtime')
      return null
    }
    key = `${items.join('.')}.${key}`
  }
  if (key.startsWith('.')) {
    const prefix = railsLazyPrefix(file, extractor.source, token.start)
    if (!prefix) {
      extractor.addDynamic(
        token,
        key,
        'lazy lookup outside a view, controller or mailer',
      )
      return null
    }
    key = `${prefix}${key}`
  }
  return { ...usage, key, plural: Boolean(labelled(args, 'count')) }
}

export const PRESETS = {
  // ---------------------------------------------------------- JavaScript
  'multilocale-react': {
    engine: 'javascript',
    description:
      '@multilocale/react: t() and translate(), the English text is the key',
    dependencies: ['@multilocale/react'],
    modules: ['@multilocale/react'],
    keyStyle: 'source',
    // t('__heading__', 'Quick answers'): the fallback a missing key renders
    stringSecondArgument: 'default',
    functions: [
      {
        callee: [
          't',
          'translate',
          'getTranslation().t',
          'getTranslation().translate',
        ],
      },
    ],
    factories: [
      {
        callee: ['useTranslation', 'getTranslation'],
        members: ['t', 'translate'],
        returns: 'object',
      },
    ],
  },
  i18next: {
    engine: 'javascript',
    description:
      'i18next, react-i18next, next-i18next, remix-i18next: t(), <Trans>, namespaces, plural and context suffixes',
    dependencies: [
      'i18next',
      'next-i18next',
      'react-i18next',
      'remix-i18next',
      'i18next-vue',
    ],
    modules: [
      'i18next',
      'next-i18next',
      'react-i18next',
      'remix-i18next',
      'i18next-vue',
    ],
    keyStyle: 'either',
    namespaceSeparator: ':',
    keySeparator: '.',
    namespaceOption: true,
    contextSuffix: true,
    fallbackKeys: true,
    stringSecondArgument: 'default',
    plurals: 'suffix',
    functions: [{ callee: ['t', 'i18n.t', 'i18next.t', 'props.t'] }],
    factories: [
      {
        callee: ['useTranslation', 'useT'],
        members: ['t'],
        returns: 'object',
        namespace: { arg: 0 },
        prefix: { arg: 1, property: 'keyPrefix' },
      },
      {
        callee: ['getFixedT', '*.getFixedT', 'getT'],
        namespace: { arg: 1 },
        prefix: { arg: 2, string: true },
      },
    ],
    components: [
      {
        name: 'Trans',
        key: 'i18nKey',
        namespace: 'ns',
        count: 'count',
        context: 'context',
        defaultMessage: 'defaults',
        children: 'i18next',
      },
    ],
  },
  'next-intl': {
    engine: 'javascript',
    description:
      'next-intl and use-intl: translators from useTranslations(namespace) and getTranslations()',
    dependencies: ['next-intl', 'use-intl'],
    modules: ['next-intl', 'use-intl'],
    keyStyle: 'id',
    keySeparator: '.',
    methods: ['markup', 'raw', 'rich'],
    factories: [
      {
        callee: ['createTranslator', 'getTranslations', 'useTranslations'],
        prefix: { arg: 0, string: true, property: 'namespace' },
      },
    ],
  },
  lingui: {
    engine: 'javascript',
    description:
      'Lingui: <Trans>, t`…`, msg`…`, plural(), explicit ids or generated ones',
    dependencies: ['@lingui/core', '@lingui/macro', '@lingui/react'],
    modules: ['@lingui/core', '@lingui/macro', '@lingui/react'],
    keyStyle: 'id',
    lingui: true,
    factories: [
      { callee: ['useLingui'], members: ['_', 't'], returns: 'object' },
    ],
    components: ['Trans', 'Plural', 'Select', 'SelectOrdinal'].map(name => ({
      name,
      id: 'id',
      context: 'context',
      comment: 'comment',
      defaultMessage: 'message',
      children: 'lingui',
      hash: 'lingui',
    })),
  },
  formatjs: {
    engine: 'javascript',
    description:
      'FormatJS and react-intl: <FormattedMessage>, defineMessages(), formatMessage() descriptors',
    dependencies: ['@formatjs/intl', 'react-intl'],
    modules: ['@formatjs/intl', 'react-intl'],
    keyStyle: 'id',
    descriptors: {
      collections: ['defineMessages'],
      single: ['defineMessage', 'formatMessage', '*.formatMessage'],
    },
    components: ['FormattedMessage', 'FormattedHTMLMessage'].map(name => ({
      name,
      id: 'id',
      defaultMessage: 'defaultMessage',
      comment: 'description',
      hash: 'formatjs',
    })),
  },
  'vue-i18n': {
    engine: 'javascript',
    description:
      'vue-i18n: $t() and t() in scripts and templates, v-t, <i18n-t keypath>',
    dependencies: ['petite-vue-i18n', 'vue-i18n'],
    modules: ['petite-vue-i18n', 'vue-i18n'],
    keyStyle: 'either',
    keySeparator: '.',
    vueTemplates: true,
    secondArgument: 'plural-count',
    functions: [
      { callee: ['$te', 'te', '*.$te', 'i18n.global.te'], ignore: true },
      {
        callee: [
          '$t',
          '$tc',
          '*.$t',
          '*.$tc',
          'i18n.global.t',
          'i18n.global.tc',
          't',
          'tc',
        ],
      },
    ],
    factories: [
      { callee: ['useI18n'], members: ['t', 'tc'], returns: 'object' },
    ],
  },

  // ---------------------------------------------------------- other languages
  apple: {
    engine: 'tokens',
    description:
      'Swift: NSLocalizedString, String(localized:), and SwiftUI views and modifiers whose title is a LocalizedStringKey',
    files: { '.swift': 'swift' },
    keyStyle: 'either',
    calls: [
      {
        callee: ['NSLocalizedString'],
        key: 0,
        labels: {
          namespace: 'tableName',
          comment: 'comment',
          default: 'value',
        },
      },
      {
        callee: ['AttributedString', 'String'],
        keyLabel: 'localized',
        swiftInterpolation: true,
        labels: {
          namespace: 'table',
          comment: 'comment',
          default: 'defaultValue',
        },
      },
      {
        callee: SWIFTUI_VIEWS,
        key: 0,
        firstUnlabeled: true,
        literalOnly: true,
        swiftInterpolation: true,
        labels: { namespace: ['tableName', 'table'], comment: 'comment' },
      },
      {
        callee: SWIFTUI_MODIFIERS.map(name => `*.${name}`),
        key: 0,
        firstUnlabeled: true,
        literalOnly: true,
        swiftInterpolation: true,
      },
      {
        callee: ['*.searchable'],
        keyLabel: 'prompt',
        literalOnly: true,
        swiftInterpolation: true,
      },
      // App Intents: every title, description and dialog is a
      // LocalizedStringResource
      {
        callee: [
          'Parameter',
          'DisplayRepresentation',
          'TypeDisplayRepresentation',
          'AppShortcut',
          '*.result',
        ],
        keyLabels: [
          'description',
          'dialog',
          'name',
          'shortTitle',
          'subtitle',
          'title',
        ],
        literalOnly: true,
        swiftInterpolation: true,
      },
      {
        callee: ['IntentDescription', 'IntentDialog'],
        key: 0,
        firstUnlabeled: true,
        literalOnly: true,
        swiftInterpolation: true,
      },
    ],
    // declarations typed LocalizedStringKey and the callees they define
    swiftTyped: true,
  },
  android: {
    engine: 'tokens',
    description:
      'Android: R.string, R.plurals and R.array in Kotlin and Java, @string/ in resource XML',
    files: { '.java': 'java', '.kt': 'kotlin', '.xml': 'android-xml' },
    keyStyle: 'id',
    resources: { roots: ['R', 'Res'], types: ['array', 'plurals', 'string'] },
  },
  flutter: {
    engine: 'tokens',
    description:
      'Flutter: gen-l10n getters (AppLocalizations.of(context).key), easy_localization and GetX .tr',
    files: { '.dart': 'dart' },
    keyStyle: 'id',
    accessors: {
      classes: ['AppLocalizations', 'S'],
      getters: ['l10n', 'loc'],
      ignoredMembers: [
        'current',
        'delegate',
        'hashCode',
        'localeName',
        'localizationsDelegates',
        'noSuchMethod',
        'of',
        'runtimeType',
        'supportedLocales',
        'toString',
      ],
    },
    calls: [
      { callee: ['context.tr', 'tr'], key: 0 },
      { callee: ['context.plural', 'plural'], key: 0, alwaysPlural: true },
    ],
    receiverCalls: { methods: ['plural', 'tr', 'trParams', 'trPlural'] },
  },
  gettext: {
    engine: 'tokens',
    description:
      'gettext in Python (Django, Flask-Babel), Django and Jinja templates',
    files: {
      '.py': 'python',
      '.html': 'django',
      '.j2': 'django',
      '.jinja': 'django',
      '.jinja2': 'django',
      '.txt': 'django',
    },
    keyStyle: 'source',
    calls: [
      {
        callee: onAnyObject([
          '_',
          'N_',
          '_l',
          'gettext',
          'gettext_lazy',
          'gettext_noop',
          'lazy_gettext',
          'ugettext',
          'ugettext_lazy',
          'ugettext_noop',
        ]),
        key: 0,
      },
      {
        callee: onAnyObject([
          'lazy_ngettext',
          'ngettext',
          'ngettext_lazy',
          'ungettext',
          'ungettext_lazy',
        ]),
        key: 0,
        plural: 1,
      },
      {
        callee: onAnyObject(['lazy_pgettext', 'pgettext', 'pgettext_lazy']),
        context: 0,
        key: 1,
      },
      {
        callee: onAnyObject(['npgettext', 'npgettext_lazy']),
        context: 0,
        key: 1,
        plural: 2,
      },
      { callee: onAnyObject(['dgettext']), namespace: 0, key: 1 },
      { callee: onAnyObject(['dngettext']), namespace: 0, key: 1, plural: 2 },
    ],
  },
  rails: {
    engine: 'tokens',
    description:
      'Rails i18n: t() and I18n.t() with scope:, count: and lazy .keys, in Ruby, ERB and HAML',
    files: {
      '.builder': 'ruby',
      '.erb': 'erb',
      '.haml': 'haml',
      '.jbuilder': 'ruby',
      '.rb': 'ruby',
      '.ruby': 'ruby',
    },
    keyStyle: 'id',
    calls: [
      {
        callee: [
          'I18n.t',
          'I18n.t!',
          'I18n.translate',
          'I18n.translate!',
          't',
          'translate',
        ],
        key: 0,
        parenless: true,
        labels: { default: 'default' },
      },
    ],
    transformUsage: railsUsage,
    // what Rails and rails-i18n read without the app naming them
    implicitKeys: [
      'activemodel.*',
      'activerecord.*',
      'date.*',
      'datetime.*',
      'errors.format',
      'errors.messages.*',
      'helpers.*',
      'i18n.*',
      'number.*',
      'support.*',
      'time.*',
    ],
  },
  laravel: {
    engine: 'tokens',
    // the validator, password broker and paginator read these themselves
    implicitKeys: [
      'auth.failed',
      'auth.password',
      'auth.throttle',
      'pagination.*',
      'passwords.*',
      'validation.*',
    ],
    description:
      'Laravel: __(), trans(), trans_choice(), Lang::get() and @lang in PHP and Blade',
    files: { '.blade.php': 'blade', '.php': 'php' },
    keyStyle: 'either',
    calls: [
      { callee: ['Lang.has', 'Lang.hasForLocale'], ignore: true },
      { callee: ['Lang.choice', 'trans_choice'], key: 0, alwaysPlural: true },
      { callee: ['$fail', '*.trans', 'Lang.get', '__', 'trans'], key: 0 },
    ],
  },
  jekyll: {
    engine: 'liquid',
    description: 'Jekyll: site.data.<file>.<key> lookups in Liquid templates',
    files: {
      '.html': 'liquid',
      '.liquid': 'liquid',
      '.markdown': 'liquid',
      '.md': 'liquid',
      '.xml': 'liquid',
    },
    keyStyle: 'id',
    dataFiles: ['strings'],
  },
}

const readText = file => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const readJson = file => {
  try {
    return JSON.parse(readText(file))
  } catch {
    return null
  }
}

// Which presets a codebase needs, from what it declares: manifests and
// dependency lists, never from guessing at call sites.
export function detectPresets(root, files) {
  const detected = new Set()
  const has = pattern => files.some(file => pattern.test(file))
  for (const manifest of files.filter(file =>
    /(?:^|\/)package\.json$/u.test(file),
  )) {
    const json = readJson(path.join(root, manifest))
    const dependencies = new Set(
      Object.keys({
        ...json?.dependencies,
        ...json?.devDependencies,
        ...json?.peerDependencies,
      }),
    )
    for (const [name, preset] of Object.entries(PRESETS)) {
      if (
        preset.dependencies?.some(dependency => dependencies.has(dependency))
      ) {
        detected.add(name)
      }
    }
  }
  if (has(/(?:^|\/)AndroidManifest\.xml$/u)) detected.add('android')
  if (
    has(/\.swift$/u) &&
    (has(/\.xcodeproj\//u) ||
      has(/(?:^|\/)Package\.swift$/u) ||
      has(/\.(?:xcstrings|strings)$/u))
  ) {
    detected.add('apple')
  }
  const pubspec = files.find(file => /(?:^|\/)pubspec\.yaml$/u.test(file))
  if (
    pubspec &&
    /flutter_localizations|easy_localization|get:|intl:/u.test(
      readText(path.join(root, pubspec)),
    )
  ) {
    detected.add('flutter')
  }
  const gemfile = files.find(file => /(?:^|\/)Gemfile$/u.test(file))
  if (
    (gemfile &&
      /gem ['"](?:rails|i18n)['"]/u.test(readText(path.join(root, gemfile)))) ||
    has(/(?:^|\/)config\/locales\/.+\.ya?ml$/u)
  ) {
    detected.add('rails')
  }
  const composer = files.find(file => /(?:^|\/)composer\.json$/u.test(file))
  if (
    (composer &&
      /laravel\/framework/u.test(readText(path.join(root, composer)))) ||
    has(/(?:^|\/)artisan$/u)
  ) {
    detected.add('laravel')
  }
  if (
    has(/\.py$/u) &&
    (has(/(?:^|\/)manage\.py$/u) ||
      has(/\.pot?$/u) ||
      has(/(?:^|\/)babel\.cfg$/u))
  ) {
    detected.add('gettext')
  }
  if (has(/(?:^|\/)_config\.ya?ml$/u) && has(/(?:^|\/)_data\//u)) {
    detected.add('jekyll')
  }
  // A Multilocale project whose code calls a translator of its own, such as
  // `translate(key, language)` over the dictionaries `multilocale download`
  // wrote, depends on no i18n library. Read it the @multilocale/react way:
  // t() and translate(), with the English text as the key. Only when nothing
  // else was found: an iOS or Android shell carries a few scripts too.
  if (
    detected.size === 0 &&
    files.includes('multilocale.json') &&
    has(/\.[cm]?[jt]sx?$/u)
  ) {
    detected.add('multilocale-react')
  }
  return [...detected].sort()
}

// The presets with what this codebase configures for them: Flutter's
// generated class name, Jekyll's data file.
export function configurePresets(names, { root, files, config }) {
  return names.map(name => {
    const preset = PRESETS[name]
    if (!preset) {
      throw new Error(
        `Unknown preset "${name}". Known presets: ${Object.keys(PRESETS).join(', ')}`,
      )
    }
    const configured = { name, ...preset }
    if (name === 'flutter') {
      const l10n = files.find(file => /(?:^|\/)l10n\.yaml$/u.test(file))
      const outputClass = l10n
        ? /^output-class:\s*([\w]+)/mu.exec(
            readText(path.join(root, l10n)),
          )?.[1]
        : null
      if (outputClass) {
        configured.accessors = {
          ...preset.accessors,
          classes: [...preset.accessors.classes, outputClass],
        }
      }
    }
    if (name === 'jekyll') {
      const dataFiles = (config?.paths || [])
        .map(
          entry =>
            /_data\/(?:%lang%\/)?([\w-]+)(?:\.[\w]+)?$/u.exec(entry)?.[1],
        )
        .filter(Boolean)
      if (dataFiles.length) configured.dataFiles = dataFiles
      // {% assign strings = site.data.strings %} … {{ strings.title }}
      const aliases = new Set()
      for (const file of files.filter(candidate =>
        /\.(?:html|liquid|md|markdown|xml)$/u.test(candidate),
      )) {
        const pattern = new RegExp(
          `assign\\s+(\\w+)\\s*=\\s*site\\.data\\.(?:${configured.dataFiles.join('|')})\\b(?![.\\[])`,
          'gu',
        )
        for (const match of readText(path.join(root, file)).matchAll(pattern)) {
          aliases.add(match[1])
        }
      }
      configured.aliases = [...aliases]
    }
    if (name === 'i18next') {
      Object.assign(configured, i18nextSeparators(root, files))
    }
    Object.assign(configured, config?.missing?.presetOptions?.[name])
    // project wrappers declared in multilocale.json: { "preset": "apple", "callee": ["Text"], "keyLabel": "key" }
    const custom = (config?.missing?.functions || [])
      .filter(spec => spec.preset === name)
      .map(({ preset: _preset, ...spec }) => ({
        ...spec,
        callee: [].concat(spec.callee),
      }))
    if (custom.length && configured.engine === 'javascript') {
      configured.functions = [...custom, ...(configured.functions || [])]
    } else if (custom.length) {
      configured.calls = [...custom, ...(configured.calls || [])]
    }
    return configured
  })
}

// i18next splits keys on `:` and `.` unless the codebase turns that off,
// which every project with natural-language keys must do: read it from its
// i18next init options or its extractor's config.
function i18nextSeparators(root, files) {
  const options = {}
  const candidates = files.filter(file =>
    /(?:^|\/)[^/]*(?:i18n|i18next|locali[sz]ation)[^/]*\.(?:[cm]?[jt]sx?|json)$/iu.test(
      file,
    ),
  )
  for (const file of candidates) {
    const source = readText(path.join(root, file))
    const namespace = /nsSeparator['"]?\s*:\s*(false|['"][^'"]*['"])/u.exec(
      source,
    )
    if (namespace && !('namespaceSeparator' in options)) {
      options.namespaceSeparator =
        namespace[1] === 'false' ? null : namespace[1].slice(1, -1)
    }
    const key = /keySeparator['"]?\s*:\s*(false|['"][^'"]*['"])/u.exec(source)
    if (key && !('keySeparator' in options)) {
      options.keySeparator = key[1] === 'false' ? null : key[1].slice(1, -1)
    }
  }
  return options
}
