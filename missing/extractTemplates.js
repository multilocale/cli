/* Copyright 2013 - 2026 Waiterio LLC */

import { extractJavascript } from './extractJavascript.js'
import { extractTokens } from './extractTokens.js'
import { createLocator } from './text.js'

const lineOf = (source, offset) => source.slice(0, offset).split('\n').length

// ---------- code segments of server-side templates

// `<% … %>`, `<%= … %>` and `<%- … -%>`, without `<%# comments %>`.
export function erbSegments(source) {
  const segments = []
  for (const match of source.matchAll(/<%(?!#)(?:==|=|-)?([\s\S]*?)-?%>/gu)) {
    segments.push({ code: match[1], line: lineOf(source, match.index) })
  }
  return segments
}

// HAML: `= code`, `- code`, `%tag{ attrs }= code`, `(attr=code)` and `#{…}`
// in plain text. Filters (`:javascript`) and `-#` comments are skipped with
// their indented block.
export function hamlSegments(source) {
  const segments = []
  const lines = source.split('\n')
  let skipIndent = null
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]
    const indent = raw.length - raw.trimStart().length
    let line = raw.trim()
    if (skipIndent !== null) {
      if (line === '' || indent > skipIndent) continue
      skipIndent = null
    }
    if (!line) continue
    // a :ruby filter's indented block is plain Ruby
    if (line === ':ruby') {
      const block = []
      const start = index + 2
      while (
        index + 1 < lines.length &&
        (lines[index + 1].trim() === '' ||
          lines[index + 1].length - lines[index + 1].trimStart().length >
            indent)
      ) {
        index += 1
        block.push(lines[index])
      }
      segments.push({ code: block.join('\n'), line: start })
      continue
    }
    if (
      line.startsWith('-#') ||
      /^:[\w-]+$/u.test(line) ||
      line.startsWith('/')
    ) {
      skipIndent = indent
      continue
    }
    const lineNumber = index + 1
    const code = []
    // continuation lines: a trailing comma or pipe joins the next line
    // A trailing comma continues Ruby on the next line, and so does HAML's
    // ` |` marker; the `|` closing `do |primary|` is a block parameter.
    const multiline = text =>
      /\s\|\s*$/u.test(text) && !/\|[^|]*\|\s*$/u.test(text)
    const continued = text => {
      let joined = text
      while (
        (/,\s*$/u.test(joined) || multiline(joined)) &&
        index + 1 < lines.length
      ) {
        index += 1
        joined += `\n${lines[index].trim().replace(/\s\|\s*$/u, '')}`
      }
      return joined
    }
    const element = /^(?:[%.#][\w:-]+)+/u.exec(line)
    if (element) {
      line = line.slice(element[0].length)
      for (;;) {
        if (
          line.startsWith('{') ||
          line.startsWith('(') ||
          line.startsWith('[')
        ) {
          const close = { '(': ')', '[': ']', '{': '}' }[line[0]]
          let depth = 0
          let end = 0
          let text = line
          for (;;) {
            for (end = 0; end < text.length; end += 1) {
              if (text[end] === line[0]) depth += 1
              else if (text[end] === close && --depth === 0) break
            }
            if (end < text.length || index + 1 >= lines.length) break
            index += 1
            text += `\n${lines[index]}`
            depth = 0
          }
          const attributes = text.slice(0, end + 1)
          if (line[0] === '(') {
            // HTML-style attributes: only `name=code` values are Ruby
            for (const match of attributes.matchAll(
              /[\w:-]+\s*=\s*([^\s"')][^\s)]*(?:\([^)]*\))?)/gu,
            )) {
              code.push(match[1])
            }
          } else {
            code.push(attributes.slice(1, -1))
          }
          line = text
            .slice(end + 1)
            .split('\n')
            .at(-1)
        } else break
      }
      line = line.replace(/^[<>]+/u, '')
    }
    const trimmed = line.trimStart()
    if (/^(?:!=|&=|=|~|-)(?!-)/u.test(trimmed)) {
      code.push(continued(trimmed.replace(/^(?:!=|&=|=|~|-)/u, '')))
    } else {
      for (const match of trimmed.matchAll(/#\{([^}]*)\}/gu)) {
        code.push(match[1])
      }
    }
    for (const segment of code) {
      segments.push({ code: segment, line: lineNumber })
    }
  }
  return segments
}

// Blade: `{{ }}`, `{!! !!}`, directive arguments, `@php` blocks and
// `<?php ?>`. `@lang(…)` and `@choice(…)` are Laravel's translator.
export function bladeSegments(source) {
  const segments = []
  const withoutComments = source.replace(/\{\{--[\s\S]*?--\}\}/gu, match =>
    match.replace(/[^\n]/gu, ' '),
  )
  for (const match of withoutComments.matchAll(
    /\{!!([\s\S]*?)!!\}|\{\{([\s\S]*?)\}\}|<\?php([\s\S]*?)(?:\?>|$)|@php([\s\S]*?)@endphp/gu,
  )) {
    const code = match[1] ?? match[2] ?? match[3] ?? match[4]
    segments.push({ code, line: lineOf(withoutComments, match.index) })
  }
  for (const match of withoutComments.matchAll(/@(\w+)\s*\(/gu)) {
    let depth = 0
    let end = match.index + match[0].length - 1
    for (; end < withoutComments.length; end += 1) {
      if (withoutComments[end] === '(') depth += 1
      else if (withoutComments[end] === ')' && --depth === 0) break
    }
    const args = withoutComments.slice(match.index + match[0].length, end)
    const name =
      match[1] === 'lang' ? '__' : match[1] === 'choice' ? 'trans_choice' : null
    segments.push({
      code: name ? `${name}(${args})` : args,
      line: lineOf(withoutComments, match.index),
    })
  }
  return segments
}

export function extractSegments({
  file,
  segments,
  language,
  preset,
  constants = null,
}) {
  const usages = []
  const dynamic = []
  for (const segment of segments) {
    const result = extractTokens({
      file,
      source: segment.code,
      language,
      preset,
      lineOffset: segment.line - 1,
      constants,
    })
    usages.push(...result.usages)
    dynamic.push(...result.dynamic)
  }
  return { usages, dynamic }
}

// ---------- Django and Jinja templates

// What Django's makemessages writes for a template: `%` doubled, `{{ var }}`
// as `%(var)s`, and `trimmed` collapsing each line break with its indentation.
function djangoBlock(body, trimmed) {
  let message = body
    .replace(/%/gu, '%%')
    .replace(/\{\{\s*([\w.]+)\s*\}\}/gu, (match, name) => `%(${name})s`)
  if (trimmed) message = message.trim().replace(/\s*\n\s*/gu, ' ')
  return message
}

const unquote = value => value.slice(1, -1).replace(/\\(["'\\])/gu, '$1')

export function extractDjangoTemplate({ file, source, preset }) {
  const usages = []
  const dynamic = []
  const locate = createLocator(source)
  const add = (offset, usage) =>
    usages.push({
      preset: preset.name,
      confidence: 'static',
      kind: 'template',
      namespace: null,
      file,
      ...locate(offset),
      ...usage,
    })
  const consumed = []

  // Blocks first, so an inline tag inside one is not read twice.
  const blocks = [
    // Django: {% blocktranslate [trimmed] [context "c"] [count n=x] %}
    /\{%-?\s*(blocktrans|blocktranslate)\b([^%]*)-?%\}([\s\S]*?)(?:\{%-?\s*plural\s*-?%\}([\s\S]*?))?\{%-?\s*(?:endblocktrans|endblocktranslate)\s*-?%\}/gu,
    // Jinja: {% trans [trimmed] [count=n] %}…{% pluralize %}…{% endtrans %}
    /\{%-?\s*(trans)\b((?:\s+(?!["'])[^%]*)?)-?%\}((?:(?!\{%-?\s*(?:trans|translate|blocktrans|blocktranslate)\b)[\s\S])*?)(?:\{%-?\s*pluralize\b[^%]*-?%\}((?:(?!\{%-?\s*(?:trans|translate|blocktrans|blocktranslate)\b)[\s\S])*?))?\{%-?\s*endtrans\s*-?%\}/gu,
  ]
  for (const block of blocks) {
    for (const match of source.matchAll(block)) {
      consumed.push([match.index, match.index + match[0].length])
      const context = /context\s+("[^"]*"|'[^']*')/u.exec(match[2])
      add(match.index, {
        key: djangoBlock(match[3], /\btrimmed\b/u.test(match[2])),
        context: context ? unquote(context[1]) : null,
        plural: match[4] !== undefined,
      })
    }
  }

  const inline =
    /\{%-?\s*(?:trans|translate)\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s%]+)((?:\s+(?:context\s+(?:"[^"]*"|'[^']*')|noop|as\s+\w+))*)\s*-?%\}/gu
  for (const match of source.matchAll(inline)) {
    if (
      consumed.some(([from, to]) => match.index >= from && match.index < to)
    ) {
      continue
    }
    consumed.push([match.index, match.index + match[0].length])
    if (!/^["']/u.test(match[1])) {
      dynamic.push({
        preset: preset.name,
        pattern: null,
        code: match[0],
        reason: 'variable translated at runtime',
        file,
        ...locate(match.index),
      })
      continue
    }
    const context = /context\s+("[^"]*"|'[^']*')/u.exec(match[2])
    add(match.index, {
      key: unquote(match[1]).replace(/%/gu, '%%'),
      context: context ? unquote(context[1]) : null,
    })
  }

  // gettext calls inside any other tag or variable: `{{ _("Save") }}`,
  // `{% firstof _("A") %}`, `|default:_("None")`
  for (const match of source.matchAll(
    /\{\{([\s\S]*?)\}\}|\{%([\s\S]*?)%\}/gu,
  )) {
    if (
      consumed.some(([start, end]) => match.index >= start && match.index < end)
    ) {
      continue
    }
    const code = match[1] ?? match[2]
    if (!/\b(?:_|gettext|ngettext|pgettext|npgettext)\s*\(/u.test(code)) {
      continue
    }
    const result = extractTokens({
      file,
      source: code,
      language: 'python',
      preset,
      lineOffset: lineOf(source, match.index) - 1,
    })
    usages.push(...result.usages)
    dynamic.push(...result.dynamic)
  }
  return { usages, dynamic }
}

// ---------- Android resource XML

// Strings the AndroidX and Material libraries ship, which layouts reference
// (`app:layout_behavior="@string/appbar_scrolling_view_behavior"`).
export const isLibraryResource = name =>
  /^(?:abc|mtrl|material|m3|androidx|exo|common_google)_|_behavior$/u.test(name)

export function extractAndroidXml({ file, source, preset }) {
  const locate = createLocator(source)
  const usages = []
  for (const match of source.matchAll(/@(string|plurals|array)\/([\w.]+)/gu)) {
    if (isLibraryResource(match[2])) continue
    if (
      source[match.index - 1] === ':' ||
      source.slice(Math.max(0, match.index - 8), match.index) === 'android:'
    ) {
      continue
    }
    usages.push({
      preset: preset.name,
      confidence: 'static',
      kind: 'resource',
      namespace: null,
      key: match[2],
      plural: match[1] === 'plurals',
      optional: match[1] === 'array',
      file,
      ...locate(match.index),
    })
  }
  return { usages, dynamic: [] }
}

// ---------- Liquid (Jekyll data files)

export function extractLiquid({ file, source, preset }) {
  const locate = createLocator(source)
  const usages = []
  const dynamic = []
  const files = preset.dataFiles.map(name => `site\\.data\\.${name}`)
  const owners = [
    ...files,
    ...(preset.aliases || []).map(alias => `(?<![\\w.])${alias}`),
  ].join('|')
  const lookup = new RegExp(
    `(?:${owners})(?:\\.([\\w-]+)|\\[\\s*(["'])([^"']+)\\2\\s*\\]|\\[([^\\]]+)\\])`,
    'gu',
  )
  // Only inside Liquid output and tags: a post that writes about
  // `site.data.strings.title` in its prose looks nothing up.
  for (const block of source.matchAll(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/gu)) {
    for (const match of block[0].matchAll(lookup)) {
      const offset = block.index + match.index
      const key = match[1] ?? match[3]
      if (key) {
        usages.push({
          preset: preset.name,
          confidence: 'static',
          kind: 'template',
          namespace: null,
          key,
          file,
          ...locate(offset),
        })
      } else {
        dynamic.push({
          preset: preset.name,
          pattern: null,
          code: match[0],
          reason: 'key computed at runtime',
          file,
          ...locate(offset),
        })
      }
    }
  }
  return { usages, dynamic }
}

// ---------- Vue single-file components

function templateBlock(source) {
  const start = /<template(?:\s[^>]*)?>/u.exec(source)
  if (!start) return null
  const end = source.lastIndexOf('</template>')
  if (end <= start.index) return null
  return {
    content: source.slice(start.index + start[0].length, end),
    offset: start.index + start[0].length,
  }
}

export async function extractVueTemplate({
  file,
  source,
  presets,
  facts = null,
}) {
  const block = templateBlock(source)
  if (!block) return { usages: [], dynamic: [], errors: [] }
  const expressions = []
  const { content, offset } = block
  const push = (code, index) =>
    expressions.push({ code, line: lineOf(source, offset + index) })
  for (const match of content.matchAll(/\{\{([\s\S]*?)\}\}/gu)) {
    push(match[1], match.index)
  }
  for (const match of content.matchAll(
    /\s(?::|v-bind:|v-on:|@|v-(?!for\b|slot\b)[\w-]+(?::[\w.-]+)?)([\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu,
  )) {
    push(match[2] ?? match[3], match.index)
  }
  const usages = []
  const dynamic = []
  const errors = []
  const vuePreset = presets.find(preset => preset.vueTemplates)
  for (const match of content.matchAll(
    /<(i18n-t|i18n|Translation)\b[^>]*?\s(?:keypath|path)\s*=\s*(["'])([^"']+)\2/gu,
  )) {
    usages.push({
      preset: vuePreset?.name ?? presets[0].name,
      confidence: 'static',
      kind: 'component',
      namespace: null,
      key: match[3],
      file,
      line: lineOf(source, offset + match.index),
      column: 1,
    })
  }
  for (const expression of expressions) {
    for (const code of [`(${expression.code}\n)`, expression.code]) {
      // eslint-disable-next-line no-await-in-loop
      const result = await extractJavascript({
        file,
        source: code,
        presets,
        lang: 'ts',
        lineOffset: expression.line - 1,
        sharedFacts: facts,
      })
      if (result.errors.length) continue
      usages.push(...result.usages)
      dynamic.push(...result.dynamic)
      break
    }
  }
  // v-t="'key'" and v-t="{ path: 'key' }"
  for (const match of content.matchAll(
    /\sv-t\s*=\s*(?:"([^"]*)"|'([^']*)')/gu,
  )) {
    const value = (match[1] ?? match[2]).trim()
    const key =
      /^['"`]([^'"`]+)['"`]$/u.exec(value)?.[1] ??
      /path\s*:\s*['"`]([^'"`]+)['"`]/u.exec(value)?.[1]
    if (key) {
      usages.push({
        preset: vuePreset?.name ?? presets[0].name,
        confidence: 'static',
        kind: 'directive',
        namespace: null,
        key,
        file,
        line: lineOf(source, offset + match.index),
        column: 1,
      })
    }
  }
  return { usages, dynamic, errors }
}
