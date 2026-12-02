/* Copyright 2013 - 2026 Waiterio LLC */

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { describe, expect, it } from 'vitest'

import {
  bladeSegments,
  erbSegments,
  extractAndroidXml,
  extractDjangoTemplate,
  extractLiquid,
  extractSegments,
  extractVueTemplate,
  hamlSegments,
  isLibraryResource,
} from '../missing/extractTemplates.js'
import {
  collectConstants,
  extractTokens,
  literalOf,
  literalsOf,
  matchesPath,
  railsLazyPrefix,
} from '../missing/extractTokens.js'
import { tokenize } from '../missing/lexer.js'
import { configurePresets } from '../missing/presets.js'
import {
  calleeSpecs,
  collectLocalizedCallees,
  readType,
  typedLiterals,
} from '../missing/swiftLocalized.js'

const preset = (name, config = null, files = []) =>
  configurePresets([name], { root: '/tmp', files, config })[0]
const keys = result => result.usages.map(usage => usage.key)

describe('token helpers', () => {
  it('matches dotted callee paths', () => {
    expect(matchesPath('I18n.t', ['I18n.t'])).toBe(true)
    expect(matchesPath('Foo.I18n.t', ['I18n.t'])).toBe(true)
    expect(matchesPath('anything.trans', ['*.trans'])).toBe(true)
    expect(matchesPath('t', ['I18n.t'])).toBe(false)
  })

  it('joins literals the way each language concatenates them', () => {
    const tokens = (source, language) => tokenize(source, language)
    expect(literalOf(tokens('"a" + "b"', 'swift'), 'swift')).toBe('ab')
    expect(literalOf(tokens("'a' . 'b'", 'php'), 'php')).toBe('ab')
    expect(literalOf(tokens("'a' 'b'", 'python'), 'python')).toBe('ab')
    expect(literalOf(tokens(':title', 'ruby'), 'ruby')).toBe('title')
    expect(literalOf(tokens('"a" + b', 'swift'), 'swift')).toBeNull()
    expect(literalOf(tokens('"a" +', 'swift'), 'swift')).toBeNull()
    expect(literalOf(tokens('"a" "b"', 'swift'), 'swift')).toBeNull()
    expect(literalsOf(tokens('on ? "On" : "Off"', 'swift'), 'swift')).toEqual([
      'On',
      'Off',
    ])
    expect(literalsOf(tokens('f(x) ? "a" : b', 'swift'), 'swift')).toBeNull()
    expect(literalsOf(tokens('x ? "a"', 'swift'), 'swift')).toBeNull()
  })

  it('collects only what reads as a constant', () => {
    const constants = collectConstants(
      `enum LocalizationKey {
         static let appTitle = "APP_TITLE"
         let typed: String = "TYPED"
       }
       var local = "not a constant"
       let combined = "a" + suffix`,
      'swift',
    )
    expect([...constants.keys()].sort()).toEqual([
      'LocalizationKey.appTitle',
      'LocalizationKey.typed',
      'appTitle',
      'typed',
    ])
    expect([
      ...collectConstants("TITLE = 'Title'\ntype = 'home'", 'python').keys(),
    ]).toEqual(['TITLE'])
    expect([
      ...collectConstants("Default = 'x'\nlower = 'y'", 'ruby').keys(),
    ]).toEqual(['Default'])
  })
})

describe('apple', () => {
  const apple = preset('apple')
  const swift = source =>
    extractTokens({
      file: 'View.swift',
      source,
      language: 'swift',
      preset: apple,
    })

  it('reads the Foundation and SwiftUI calls that localize a literal', () => {
    const result = swift(`
      struct ContentView: View {
        var body: some View {
          Text("APP_TITLE")
          Text("WELCOME \\(name) %")
          Text(verbatim: "v1.2.3")
          Text(title)
          Text("SAVE", tableName: "Settings", comment: "Toolbar")
          Button("CONTINUE") { go() }
          Button(action: go) { Label("SETTINGS", systemImage: "gear") }
          List {}.navigationTitle("LIST").searchable(text: $q, prompt: "SEARCH")
          Toggle(isOn ? "ON" : "OFF", isOn: $isOn)
        }
      }
      let a = NSLocalizedString("CANCEL", tableName: "Buttons", comment: "Cancel button")
      let b = String(localized: "DONE", comment: "Done")
      let c = String(describing: x)
      let d = NSLocalizedString(key, comment: "")
    `)
    expect(
      result.usages.map(usage => [usage.key, usage.namespace, usage.comment]),
    ).toEqual([
      ['APP_TITLE', null, null],
      ['WELCOME %@ %%', null, null],
      ['SAVE', 'Settings', 'Toolbar'],
      ['CONTINUE', null, null],
      ['SETTINGS', null, null],
      ['LIST', null, null],
      ['SEARCH', null, null],
      ['ON', null, null],
      ['OFF', null, null],
      ['CANCEL', 'Buttons', 'Cancel button'],
      ['DONE', null, 'Done'],
    ])
    expect(result.usages[1].formatPattern).toBe(
      '^WELCOME %(?:@|ll[dui]|l?[dfui]|l?f|lf) %%$',
    )
    expect(result.dynamic.map(site => site.code)).toEqual([
      'NSLocalizedString(key, comment: "")',
    ])
  })

  it('reads App Intents resources', () => {
    const result = swift(`
      struct PostIntent: AppIntent {
        @Parameter(title: "Caption", description: "Text to post")
        var caption: String
        func perform() async throws -> some IntentResult {
          return .result(dialog: "Posted")
        }
        static let description = IntentDescription("Compose a post")
      }`)
    expect(keys(result).sort()).toEqual([
      'Caption',
      'Compose a post',
      'Posted',
      'Text to post',
    ])
  })

  it('skips #Preview blocks and PreviewProvider structs', () => {
    const result = swift(`
      #Preview { Text("Item 1") }
      struct Row_Previews: PreviewProvider { static var previews: some View { Text("Sample") } }
      struct Row: View { var body: some View { Text("Real") } }`)
    expect(keys(result)).toEqual(['Real'])
  })

  it('learns callees from LocalizedStringKey parameters', () => {
    const callees = collectLocalizedCallees(`
      public struct PlaceholderView: View {
        public let iconName: String
        public let title: LocalizedStringKey
        public let message: LocalizedStringKey?
        public init(iconName: String, title: LocalizedStringKey, message: LocalizedStringKey) {}
        var computed: LocalizedStringKey { "x" }
      }
      enum Validity { case valid, invalid(description: LocalizedStringKey), named(LocalizedStringKey) }
      func makeLabel(_ title: LocalizedStringKey, subtitle: LocalizedStringKey? = nil, icon: String) -> some View {}
      func generic<T>(value: T) {}
    `)
    const specs = calleeSpecs(callees)
    const configured = { ...apple, calls: [...apple.calls, ...specs] }
    const result = extractTokens({
      file: 'Usage.swift',
      language: 'swift',
      preset: configured,
      source: `
        PlaceholderView(iconName: "tray", title: "empty.title", message: "empty.message")
        return .invalid(description: "tags.invalid")
        makeLabel("label.title", subtitle: "label.subtitle", icon: "gear")
        Validity.named("named.value")
      `,
    })
    expect(keys(result).sort()).toEqual([
      'empty.message',
      'empty.title',
      'label.subtitle',
      'label.title',
      'named.value',
      'tags.invalid',
    ])
  })

  it('reads literals that a declared type localizes', () => {
    const found = typedLiterals(
      tokenize(
        `
        let accessibilityLabel: LocalizedStringKey = "a11y.posts"
        static let title: LocalizedStringResource = "intent.title"
        @State private var error: LocalizedStringKey?
        var label: LocalizedStringKey {
          switch self {
          case .status: "label.status"
          case .poll: return "label.poll"
          default: .init("label.default")
          }
        }
        func value(flag: Bool) -> LocalizedStringKey { flag ? "value.on" : "value.off" }
        static var cases: [Self: DisplayRepresentation] = [.home: .init(title: "Home", subtitle: "Start"), .direct: "Private"]
        var list: [LocalizedStringKey] { ["first"] }
        func plain() -> String { "not localized" }
        func reset() { error = "error.reset" }
        `,
        'swift',
      ),
    )
    const literal = item =>
      item.tokens.map(token => token.value ?? '').join(' ')
    expect(found.map(literal)).toEqual([
      'a11y.posts',
      'intent.title',
      'label.status',
      'label.poll',
      'label.default',
      'value.on',
      'value.off',
      'Home',
      'Start',
      'Private',
      'first',
      'error.reset',
    ])
  })

  it('reads types, optionals, generics and localized collections', () => {
    const type = source => {
      const tokens = tokenize(source, 'swift')
      const { end, localized, collection } = readType(tokens, 0)
      return { end: end === tokens.length, localized, collection }
    }
    expect(type('LocalizedStringKey?')).toEqual({
      end: true,
      localized: true,
      collection: false,
    })
    expect(type('String.LocalizationValue')).toEqual({
      end: true,
      localized: true,
      collection: false,
    })
    expect(type('@escaping some LocalizedStringKey')).toEqual({
      end: true,
      localized: true,
      collection: false,
    })
    expect(type('Binding<String>')).toEqual({
      end: true,
      localized: false,
      collection: false,
    })
    expect(type('[Self: DisplayRepresentation]?')).toEqual({
      end: true,
      localized: false,
      collection: true,
    })
    expect(type('(Int) -> Void')).toMatchObject({ localized: false })
  })

  it('resolves constants for the calls that localize a value', () => {
    const constants = collectConstants(
      'enum Keys { static let title = "TITLE" }\nlet bare = "BARE"',
      'swift',
    )
    const custom = preset('apple', {
      missing: {
        functions: [{ preset: 'apple', callee: 'Text', keyLabel: 'key' }],
      },
    })
    const result = extractTokens({
      file: 'A.swift',
      language: 'swift',
      preset: custom,
      constants,
      source:
        'Text(key: Keys.title)\nText(key: bare)\nText(Keys.title)\nText(key: Keys.unknown)',
    })
    expect(result.usages.map(usage => [usage.key, usage.confidence])).toEqual([
      ['TITLE', 'static'],
      ['BARE', 'inferred'],
    ])
    expect(result.dynamic).toHaveLength(1)
  })
})

describe('android', () => {
  const android = preset('android')
  it('reads R.string, R.plurals and optional R.array references in code', () => {
    const result = extractTokens({
      file: 'Main.kt',
      language: 'kotlin',
      preset: android,
      source: `
        Text(stringResource(R.string.save_changes))
        pluralStringResource(R.plurals.items, count, count)
        val labels = resources.getStringArray(R.array.labels)
        getString(com.example.app.R.string.qualified)
        getString(android.R.string.ok)
        Res.string.compose_multiplatform
        resources.getIdentifier("name", "string", packageName)`,
    })
    expect(
      result.usages.map(usage => [
        usage.key,
        usage.plural,
        Boolean(usage.optional),
      ]),
    ).toEqual([
      ['save_changes', false, false],
      ['items', true, false],
      ['labels', false, true],
      ['qualified', false, false],
      ['compose_multiplatform', false, false],
    ])
    expect(result.dynamic.map(site => site.reason)).toEqual([
      'resource looked up by name',
    ])
  })

  it('reads @string references in resource XML, never the platform or library ones', () => {
    const result = extractAndroidXml({
      file: 'res/layout/main.xml',
      preset: android,
      source: `<TextView android:text="@string/title" app:layout_behavior="@string/appbar_scrolling_view_behavior"
        android:hint="@android:string/cancel" android:entries="@array/choices"><plurals>@plurals/count</plurals></TextView>`,
    })
    expect(
      result.usages.map(usage => [usage.key, usage.plural, usage.optional]),
    ).toEqual([
      ['title', false, false],
      ['choices', false, true],
      ['count', true, false],
    ])
    expect(isLibraryResource('mtrl_picker_title')).toBe(true)
    expect(isLibraryResource('fab_add')).toBe(false)
  })
})

describe('flutter', () => {
  const flutter = preset('flutter', null, ['l10n.yaml'])
  it('reads generated getters, bound and unbound, and easy_localization keys', () => {
    const result = extractTokens({
      file: 'lib/home.dart',
      language: 'dart',
      preset: flutter,
      source: `
        Widget build(BuildContext context) {
          final localizations = AppLocalizations.of(context)!;
          final l10n = context.l10n;
          return Column(children: [
            Text(AppLocalizations.of(context)!.title),
            Text(localizations.subtitle),
            Text(localizations!.greeting('Ada')),
            Text(l10n.footer),
            Text(context.l10n.direct),
            Text(S.of(context).legacy),
            Text(S.current.current_key),
            Text(localizations.localeName),
            Text('save_changes'.tr()),
            Text(tr('cancel')),
            Text(context.tr('ok')),
            Text('items'.plural(3)),
            Text(plural('files', 2)),
            Text('getx'.tr),
            Text('\${dynamic}'.tr()),
          ]);
        }`,
    })
    expect(result.usages.map(usage => usage.key).sort()).toEqual([
      'cancel',
      'current_key',
      'direct',
      'files',
      'footer',
      'getx',
      'greeting',
      'items',
      'legacy',
      'ok',
      'save_changes',
      'subtitle',
      'title',
    ])
    expect(result.dynamic).toHaveLength(1)
  })
})

describe('gettext', () => {
  const gettext = preset('gettext')
  it('reads every gettext function with its context, plural and domain', () => {
    const result = extractTokens({
      file: 'views.py',
      language: 'python',
      preset: gettext,
      source: `
        from django.utils.translation import gettext_lazy as _
        label = _('Save changes')
        joined = _('Hello, '
                   'world')
        n = ngettext('One file', '%(n)d files', count)
        p = pgettext('button', 'Save')
        np = npgettext('month', 'May', 'Mays', 2)
        d = dgettext('errors', 'Invalid')
        x = translation.gettext('Qualified')
        marker = N_('Whole tooth')
        f = _(f"{color} is invalid")
        formatted = _("Unknown {type}".format(type=t))
      `,
    })
    expect(
      result.usages.map(usage => [
        usage.key,
        usage.context,
        usage.plural,
        usage.namespace,
      ]),
    ).toEqual([
      ['Save changes', null, false, null],
      ['Hello, world', null, false, null],
      ['One file', null, true, null],
      ['Save', 'button', false, null],
      ['May', 'month', true, null],
      ['Invalid', null, false, 'errors'],
      ['Qualified', null, false, null],
      ['Whole tooth', null, false, null],
    ])
    expect(result.dynamic).toHaveLength(2)
  })

  it('reads Django and Jinja template tags the way makemessages does', () => {
    const result = extractDjangoTemplate({
      file: 'templates/page.html',
      preset: gettext,
      source: `{% load i18n %}
        {% trans "Save" %} {% translate '100%' context "progress" as label %} {% trans variable %}
        {% blocktranslate trimmed with name=user.name %}
          Hello {{ name }},
          welcome.
        {% endblocktranslate %}
        {% blocktrans count counter=items|length %}One item{% plural %}{{ counter }} items{% endblocktrans %}
        {% blocktrans context "greeting" %}Hi{% endblocktrans %}
        {% trans count=n %}One page{% pluralize %}{{ n }} pages{% endtrans %}
        {{ _("Jinja call") }} {{ value|default:_("None") }} {% firstof _("First") %} {{ plain }}`,
    })
    expect(
      result.usages.map(usage => [
        usage.key,
        usage.context,
        Boolean(usage.plural),
      ]),
    ).toEqual([
      ['Hello %(name)s, welcome.', null, false],
      ['One item', null, true],
      ['Hi', 'greeting', false],
      ['One page', null, true],
      ['Save', null, false],
      ['100%%', 'progress', false],
      ['Jinja call', null, false],
      ['None', null, false],
      ['First', null, false],
    ])
    expect(result.dynamic.map(site => site.reason)).toEqual([
      'variable translated at runtime',
    ])
  })
})

describe('rails', () => {
  const rails = preset('rails')
  const ruby = (source, file = 'app/models/user.rb') =>
    extractTokens({ file, source, language: 'ruby', preset: rails })

  it('reads t and I18n.t with symbols, scopes, counts and defaults', () => {
    const result = ruby(`
      I18n.t('admin.title')
      t(:title, scope: [:admin, :accounts])
      t('name', scope: 'users.form')
      I18n.t :plain_call, count: 3
      t('greeting', default: 'Hi')
      t("admin.#{key}")
      t(:x, scope: [:a, dynamic])
      t('.lazy')
      t(@flag ? 'a.on' : 'a.off')
    `)
    expect(
      result.usages.map(usage => [
        usage.key,
        usage.plural,
        usage.defaultMessage,
      ]),
    ).toEqual([
      ['admin.title', false, null],
      ['admin.accounts.title', false, null],
      ['users.form.name', false, null],
      ['plain_call', true, null],
      ['greeting', false, 'Hi'],
      ['a.on', false, null],
      ['a.off', false, null],
    ])
    expect(result.dynamic.map(site => [site.pattern, site.reason])).toEqual([
      ['admin.*', 'key computed at runtime'],
      [null, 'scope computed at runtime'],
      ['.lazy', 'lazy lookup outside a view, controller or mailer'],
    ])
  })

  it('resolves lazy lookups against views, partials, controllers and mailers', () => {
    expect(
      railsLazyPrefix('app/views/settings/profiles/show.html.haml', '', 0),
    ).toBe('settings.profiles.show')
    expect(
      railsLazyPrefix('app/views/admin/accounts/_form.html.erb', '', 0),
    ).toBe('admin.accounts.form')
    const controller =
      'class Admin::AccountsController\n  def index\n  end\n  def update\n    t(".saved")\n  end\nend'
    expect(
      railsLazyPrefix(
        'app/controllers/admin/accounts_controller.rb',
        controller,
        controller.indexOf('t('),
      ),
    ).toBe('admin.accounts.update')
    expect(
      railsLazyPrefix(
        'app/mailers/user_mailer.rb',
        'def welcome\n t(".subject")',
        20,
      ),
    ).toBe('user_mailer.welcome')
    expect(
      railsLazyPrefix('app/controllers/a_controller.rb', 't(".x")', 0),
    ).toBeNull()
    expect(railsLazyPrefix('lib/task.rb', '', 0)).toBeNull()
    const result = ruby(
      'def show\n  flash[:notice] = t(".saved")\nend',
      'app/controllers/posts_controller.rb',
    )
    expect(keys(result)).toEqual(['posts.show.saved'])
  })

  it('reads the Ruby of ERB and HAML templates', () => {
    expect(
      erbSegments(
        '<h1><%= t(".title") %></h1><%# t("comment") %><%- t("trim") -%>',
      ).map(segment => segment.code.trim()),
    ).toEqual(['t(".title")', 't("trim")'])
    const haml = hamlSegments(`%h1= t('.title')
.notice{ title: t('.tooltip') }
%p(title=t('.html_attribute')) Plain #{t('.interpolated')}
- items.each do |item|
  = link_to t('.link',
    count: 2), path
-# t('.commented')
  = t('.inside_comment')
:javascript
  var x = "#{t('.in_filter')}"
= render_navigation do |primary|
  :ruby
    primary.item :one, t('.ruby_filter')
%td= t('.after')`)
    const result = extractSegments({
      file: 'app/views/admin/accounts/index.html.haml',
      segments: haml,
      language: 'ruby',
      preset: rails,
    })
    expect(keys(result)).toEqual([
      'admin.accounts.index.title',
      'admin.accounts.index.tooltip',
      'admin.accounts.index.html_attribute',
      'admin.accounts.index.interpolated',
      'admin.accounts.index.link',
      'admin.accounts.index.ruby_filter',
      'admin.accounts.index.after',
    ])
  })
})

describe('laravel', () => {
  const laravel = preset('laravel')
  it('reads the translator in PHP and in Blade', () => {
    const php = extractTokens({
      file: 'app/Http/Controller.php',
      language: 'php',
      preset: laravel,
      source: `<?php
        __('Save changes');
        trans('messages.welcome', ['name' => $name]);
        trans_choice('messages.apples', $count);
        Lang::get('auth.failed');
        Lang::has('maybe');
        $locale->trans('auth.invite');
        $fail('validation.custom');
        __('entities.' . $type . '_create');`,
    })
    expect(php.usages.map(usage => [usage.key, usage.plural])).toEqual([
      ['Save changes', false],
      ['messages.welcome', false],
      ['messages.apples', true],
      ['auth.failed', false],
      ['auth.invite', false],
      ['validation.custom', false],
    ])
    expect(php.dynamic.map(site => site.pattern)).toEqual(['entities.*_create'])
    const segments = bladeSegments(`{{-- {{ __('commented') }} --}}
      <h1>{{ __('Title') }}</h1> {!! trans('html.raw') !!} @lang('directive.lang') @choice('directive.choice', 2)
      @include('partials.header', ['title' => __('Included')]) Don't break on apostrophes
      @php echo __('In php'); @endphp <?php echo trans('In tags') ?>`)
    const blade = extractSegments({
      file: 'resources/views/page.blade.php',
      segments,
      language: 'php',
      preset: laravel,
    })
    expect(blade.usages.map(usage => usage.key).sort()).toEqual([
      'In php',
      'In tags',
      'Included',
      'Title',
      'directive.choice',
      'directive.lang',
      'html.raw',
    ])
  })
})

describe('jekyll', () => {
  it('reads site.data lookups and their aliases inside Liquid only', () => {
    const jekyll = {
      ...preset('jekyll', { paths: ['_data/%lang%/strings.json'] }),
      aliases: ['strings'],
    }
    const result = extractLiquid({
      file: '_layouts/home.html',
      preset: jekyll,
      source: `{%- assign strings = site.data.strings -%}
        <h1>{{ site.data.strings.home_headline }}</h1>
        <p>{{ strings.home_intro }} {{ strings["quoted-key"] }} {{ strings[page.title_key] }}</p>
        Prose about site.data.strings.not_a_lookup and strings.json`,
    })
    expect(keys(result)).toEqual(['home_headline', 'home_intro', 'quoted-key'])
    expect(result.dynamic.map(site => site.code)).toEqual([
      'strings[page.title_key]',
    ])
  })
})

describe('vue templates', () => {
  it('reads mustaches, bound attributes, v-t and <i18n-t> with the script facts', async () => {
    const vue = configurePresets(['vue-i18n'], {
      root: '/tmp',
      files: [],
      config: null,
    })
    const source = `<template>
  <div :title="$t('attribute')" @click="toast($t('handler'))">
    {{ $t('mustache') }}
    <p v-t="'directive'"></p>
    <p v-t="{ path: 'directive.object' }"></p>
    <i18n-t keypath="component.keypath" tag="p"></i18n-t>
    <span v-for="item in items">{{ $t(item.label) }}</span>
    {{ $t(tag.messageKey) }}
  </div>
</template>
<script>
export default { data: () => ({ tag: { messageKey: 'fromScript' } }) }
</script>`
    const facts = {
      constants: new Map(),
      propertyStrings: new Map([['messageKey', ['fromScript']]]),
    }
    const result = await extractVueTemplate({
      file: 'Page.vue',
      source,
      presets: vue,
      facts,
    })
    expect(result.usages.map(usage => usage.key).sort()).toEqual([
      'attribute',
      'component.keypath',
      'directive',
      'directive.object',
      'fromScript',
      'handler',
      'mustache',
    ])
    expect(result.dynamic).toHaveLength(1)
    expect(
      await extractVueTemplate({
        file: 'Empty.vue',
        source: '<script></script>',
        presets: vue,
      }),
    ).toEqual({ usages: [], dynamic: [], errors: [] })
  })
})
