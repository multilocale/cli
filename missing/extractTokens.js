/* Copyright 2013 - 2026 Waiterio LLC */

import { tokenize } from './lexer.js'
import { typedLiterals } from './swiftLocalized.js'
import { createLocator, escapeRegExp } from './text.js'

const SEPARATORS = new Set(['.', '::', '->', '?.', '!.', '&.'])
const OPEN = new Set(['(', '[', '{'])
const CLOSE = new Set([')', ']', '}'])

const isPunct = (token, value) =>
  token?.type === 'punct' && token.value === value

// `I18n.t`, `Lang::get`, `$this->translator->trans` all read as dotted paths.
function readPath(tokens, index) {
  let path = tokens[index].value
  let cursor = index + 1
  while (
    cursor + 1 < tokens.length &&
    tokens[cursor].type === 'punct' &&
    SEPARATORS.has(tokens[cursor].value) &&
    tokens[cursor + 1].type === 'identifier'
  ) {
    path += `.${tokens[cursor + 1].value}`
    cursor += 2
  }
  return { path, end: cursor }
}

// A chain starts at an identifier that is not itself a member of an
// identifier; `foo().bar(` and Swift's leading-dot modifiers start `*.bar`.
function chainStart(tokens, index) {
  const before = tokens[index - 1]
  if (before?.type === 'punct' && SEPARATORS.has(before.value)) {
    const owner = tokens[index - 2]
    if (owner?.type === 'identifier') return null
    return '*'
  }
  return ''
}

export function matchesPath(path, patterns) {
  return patterns.some(pattern => {
    if (pattern.startsWith('*.')) return path.endsWith(pattern.slice(1))
    return (
      path === pattern ||
      (pattern.includes('.') && path.endsWith(`.${pattern}`))
    )
  })
}

function readArguments(tokens, open) {
  const args = []
  let current = []
  let depth = 0
  let index = open + 1
  for (; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.type === 'punct' && OPEN.has(token.value)) depth += 1
    else if (token.type === 'punct' && CLOSE.has(token.value)) {
      if (depth === 0) break
      depth -= 1
    } else if (isPunct(token, ',') && depth === 0) {
      args.push(current)
      current = []
      continue
    }
    current.push(token)
  }
  if (current.length) args.push(current)
  return { args: args.map(parseArgument), end: index }
}

function parseArgument(tokens) {
  const [first, second, third] = tokens
  if (
    first?.type === 'identifier' &&
    second?.type === 'punct' &&
    (second.value === ':' ||
      (second.value === '=' && !isPunct(third, '=') && !isPunct(third, '>')))
  ) {
    return { label: first.value, tokens: tokens.slice(2) }
  }
  if (first?.type === 'symbol' && isPunct(second, '=>')) {
    return { label: first.value, tokens: tokens.slice(2) }
  }
  if (
    first?.type === 'string' &&
    first.value &&
    isPunct(second, ':') &&
    tokens.length > 2
  ) {
    return { label: first.value, tokens: tokens.slice(2) }
  }
  return { label: null, tokens }
}

// Static text of an argument: one literal, literals joined with `+` (`.` in
// PHP), or adjacent literals (Python, Ruby, Dart). Null when anything in it
// is computed.
export function literalOf(tokens, language) {
  return literalsOf(tokens, language)?.[0] ?? null
}

// Every value of an argument: one literal, or both branches of
// `flag ? "on" : "off"` when each is one.
export function literalsOf(tokens, language) {
  let depth = 0
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.type === 'punct' && OPEN.has(token.value)) depth += 1
    else if (token.type === 'punct' && CLOSE.has(token.value)) depth -= 1
    else if (
      depth === 0 &&
      isPunct(token, '?') &&
      !isPunct(tokens[index + 1], '.')
    ) {
      const colon = tokens.findIndex(
        (candidate, position) => position > index && isPunct(candidate, ':'),
      )
      if (colon === -1) return null
      const consequent = singleLiteral(tokens.slice(index + 1, colon), language)
      const alternate = singleLiteral(tokens.slice(colon + 1), language)
      return consequent !== null && alternate !== null
        ? [consequent, alternate]
        : null
    }
  }
  const value = singleLiteral(tokens, language)
  return value === null ? null : [value]
}

function singleLiteral(tokens, language) {
  const parts = []
  let expectOperand = true
  for (const token of tokens) {
    if (expectOperand) {
      if (token.type === 'string' && token.value !== null) {
        parts.push(token.value)
      } else if (token.type === 'symbol' && token.value !== null) {
        parts.push(token.value)
      } else return null
      expectOperand = false
    } else if (
      token.type === 'punct' &&
      (token.value === '+' || (language === 'php' && token.value === '.'))
    ) {
      expectOperand = true
    } else if (
      token.type === 'string' &&
      token.value !== null &&
      ['dart', 'python', 'ruby'].includes(language)
    ) {
      parts.push(token.value)
    } else {
      return null
    }
  }
  return expectOperand ? null : parts.join('')
}

// The static outline of a computed string argument (`foo.*.bar`).
// `'activities.' . $type . '_notification'` → `activities.*_notification`
function patternOf(tokens) {
  if (!tokens.some(token => token.type === 'string')) return null
  let outline = ''
  for (const token of tokens) {
    if (token.type === 'string') {
      outline += token.parts
        .map(part => (part.expression === undefined ? part.text : '*'))
        .join('')
    } else if (
      !(token.type === 'punct' && (token.value === '+' || token.value === '.'))
    ) {
      outline += '*'
    }
  }
  outline = outline.replace(/\*+/gu, '*')
  return /[^*]/u.test(outline) ? outline : null
}

function arrayLiteral(tokens) {
  if (!isPunct(tokens[0], '[') || !isPunct(tokens.at(-1), ']')) return null
  const items = []
  for (const token of tokens.slice(1, -1)) {
    if (isPunct(token, ',')) continue
    if (
      (token.type === 'symbol' || token.type === 'string') &&
      token.value !== null
    ) {
      items.push(token.value)
    } else return null
  }
  return items
}

const positional = (args, index) =>
  args.filter(argument => argument.label === null)[index] ?? null
const labelled = (args, label) =>
  args.find(argument => argument.label === label) ?? null

class TokenFileExtractor {
  constructor({
    file,
    source,
    language,
    preset,
    lineOffset = 0,
    constants = null,
  }) {
    this.file = file
    this.source = source
    this.language = language
    this.preset = preset
    this.locate = createLocator(source, lineOffset)
    this.tokens = tokenize(source, language)
    this.usages = []
    this.dynamic = []
    this.constants = constants
  }

  // `LocalizationKey.appTitle` or `APP_TITLE` when the codebase defines it as
  // one string constant: qualified matches are certain, bare names a guess.
  constant(tokens) {
    if (!this.constants || !tokens.length || tokens[0].type !== 'identifier') {
      return null
    }
    const names = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (
        index % 2 === 0
          ? token.type !== 'identifier'
          : !(token.type === 'punct' && SEPARATORS.has(token.value))
      ) {
        return null
      }
      if (index % 2 === 0) names.push(token.value)
    }
    if (tokens.length % 2 === 0) return null
    if (names.length > 1) {
      const qualified = this.constants.get(names.slice(-2).join('.'))
      if (qualified?.size === 1) {
        return { value: [...qualified][0], inferred: false }
      }
    }
    const bare = this.constants.get(names.at(-1))
    if (bare?.size === 1) {
      return {
        value: [...bare][0],
        inferred: true,
      }
    }
    return null
  }

  at(token) {
    return { file: this.file, ...this.locate(token.start) }
  }

  addUsage(token, usage) {
    this.usages.push({
      preset: this.preset.name,
      confidence: 'static',
      kind: 'call',
      namespace: null,
      ...usage,
      ...this.at(token),
    })
  }

  addDynamic(token, pattern, reason = 'key computed at runtime') {
    this.dynamic.push({
      preset: this.preset.name,
      pattern: pattern || null,
      code: this.source
        .slice(token.start, Math.min(this.source.length, token.start + 80))
        .split('\n')[0],
      reason,
      ...this.at(token),
    })
  }

  // ---------- calls described by the preset

  calls() {
    const specs = this.preset.calls || []
    if (!specs.length) return
    const { tokens } = this.withoutPreviews()
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (token.type !== 'identifier') continue
      const start = chainStart(tokens, index)
      if (start === null) continue
      const { path: name, end } = readPath(tokens, index)
      const path = start ? `${start}.${name}` : name
      // One callee can localize several arguments (`PlaceholderView(title:
      // message:)`), each described by its own spec; the first ignore wins.
      const matching = specs.filter(candidate =>
        matchesPath(path, candidate.callee),
      )
      if (!matching.length) continue
      if (matching[0].ignore) continue
      if (isPunct(tokens[end], '(')) {
        const { args } = readArguments(tokens, end)
        const seen = new Set()
        for (const spec of matching) {
          const shape =
            spec.keyLabels?.join(',') ?? spec.keyLabel ?? `#${spec.key ?? 0}`
          if (seen.has(shape)) continue
          seen.add(shape)
          this.call(token, spec, args)
        }
      } else if (
        matching[0].parenless &&
        tokens[end] &&
        (tokens[end].type === 'string' || tokens[end].type === 'symbol') &&
        this.locate(tokens[end].start).line === this.locate(token.start).line
      ) {
        this.call(token, matching[0], this.parenlessArguments(end))
      }
    }
  }

  // Ruby's `t '.title', count: 2` runs to the end of the line.
  parenlessArguments(index) {
    const { line } = this.locate(this.tokens[index].start)
    const collected = []
    for (let cursor = index; cursor < this.tokens.length; cursor += 1) {
      const token = this.tokens[cursor]
      if (
        this.locate(token.start).line !== line &&
        !isPunct(this.tokens[cursor - 1], ',')
      ) {
        break
      }
      if (
        isPunct(token, ')') ||
        isPunct(token, '}') ||
        isPunct(token, ']') ||
        (token.type === 'identifier' &&
          ['do', 'if', 'unless'].includes(token.value))
      ) {
        break
      }
      collected.push(token)
    }
    const args = []
    let current = []
    let depth = 0
    for (const token of collected) {
      if (token.type === 'punct' && OPEN.has(token.value)) depth += 1
      if (token.type === 'punct' && CLOSE.has(token.value)) depth -= 1
      if (isPunct(token, ',') && depth === 0) {
        args.push(current)
        current = []
      } else current.push(token)
    }
    if (current.length) args.push(current)
    return args.map(parseArgument)
  }

  call(token, spec, args) {
    if (spec.ignore) return
    if (spec.keyLabels) {
      for (const label of spec.keyLabels) {
        const argument = labelled(args, label)
        if (argument) this.emit(token, spec, args, argument.tokens)
      }
      return
    }
    const keyArgument = spec.keyLabel
      ? labelled(args, spec.keyLabel)
      : positional(args, spec.key ?? 0)
    if (!keyArgument) return
    if (spec.firstUnlabeled && args[0]?.label) return
    this.emit(token, spec, args, keyArgument.tokens)
  }

  // Swift literals localized because of a declared type.
  // `#Preview { … }` and `PreviewProvider` bodies are Xcode canvas data.
  withoutPreviews() {
    if (this.language !== 'swift') return { tokens: this.tokens }
    if (this.previewless) return { tokens: this.previewless }
    const kept = []
    for (let index = 0; index < this.tokens.length; index += 1) {
      const token = this.tokens[index]
      const preview =
        (isPunct(token, '#') && this.tokens[index + 1]?.value === 'Preview') ||
        (token.value === 'struct' &&
          this.tokens[index + 3]?.value === 'PreviewProvider')
      if (!preview) {
        kept.push(token)
        continue
      }
      let open = index
      while (open < this.tokens.length && !isPunct(this.tokens[open], '{')) {
        open += 1
      }
      let depth = 0
      for (index = open; index < this.tokens.length; index += 1) {
        if (isPunct(this.tokens[index], '{')) depth += 1
        else if (isPunct(this.tokens[index], '}') && --depth === 0) break
      }
    }
    this.previewless = kept
    return { tokens: kept }
  }

  swiftTyped() {
    if (this.language !== 'swift' || !this.preset.swiftTyped) return
    for (const { tokens, at } of typedLiterals(this.withoutPreviews().tokens)) {
      for (const { key, formatPattern } of this.keysOf(tokens, {
        literalOnly: true,
        swiftInterpolation: true,
      }) ?? []) {
        this.addUsage(at, { key, formatPattern, kind: 'typed' })
      }
    }
  }

  // The usages one key expression stands for: its literal, both branches of
  // a ternary, a constant it names, or a Swift interpolation's format key.
  keysOf(tokens, spec) {
    const literals = literalsOf(tokens, this.language)
    if (literals) {
      return literals.map(key => ({
        key,
        formatPattern: null,
        inferred: false,
      }))
    }
    // SwiftUI's Text(constant) renders the constant verbatim, so a callee
    // that localizes only literals never resolves a constant.
    if (!spec.literalOnly) {
      const constant = this.constant(tokens)
      if (constant) {
        return [
          {
            key: constant.value,
            formatPattern: null,
            inferred: constant.inferred,
          },
        ]
      }
    }
    if (spec.swiftInterpolation) {
      const interpolated = this.swiftKey(tokens)
      if (interpolated) return [{ ...interpolated, inferred: false }]
    }
    return null
  }

  emit(token, spec, args, keyTokens) {
    const keys = this.keysOf(keyTokens, spec)
    if (!keys) {
      if (!spec.literalOnly) this.addDynamic(token, patternOf(keyTokens))
      return
    }
    const option = name => {
      const label = spec.labels?.[name]
      if (!label) return null
      return (
        (Array.isArray(label) ? label : [label])
          .map(candidate => labelled(args, candidate))
          .find(Boolean) ?? null
      )
    }
    const index = name =>
      spec[name] === undefined ? null : positional(args, spec[name])
    const literal = argument =>
      argument ? literalOf(argument.tokens, this.language) : null
    const namespaceArgument = option('namespace') ?? index('namespace')
    const contextArgument = option('context') ?? index('context')
    const pluralArgument = option('plural') ?? index('plural')
    for (const { key, formatPattern, inferred } of keys) {
      const usage = {
        key,
        formatPattern,
        confidence: inferred ? 'inferred' : 'static',
        namespace: literal(namespaceArgument),
        context: literal(contextArgument),
        plural: Boolean(pluralArgument) || Boolean(spec.alwaysPlural),
        defaultMessage: literal(option('default')),
        comment: literal(option('comment')),
      }
      if (this.preset.transformUsage) {
        const transformed = this.preset.transformUsage(usage, {
          args,
          file: this.file,
          token,
          extractor: this,
        })
        if (transformed) this.addUsage(token, transformed)
      } else {
        this.addUsage(token, usage)
      }
    }
  }

  // `Text("Hello \(name)")` is looked up as "Hello %@" (or %lld, %lf… by the
  // interpolated value's type, which only the compiler knows).
  swiftKey(tokens) {
    if (tokens.length !== 1 || tokens[0].type !== 'string') return null
    let key = ''
    let pattern = ''
    for (const part of tokens[0].parts) {
      if (part.expression === undefined) {
        key += part.text.replace(/%/gu, '%%')
        pattern += escapeRegExp(part.text.replace(/%/gu, '%%'))
      } else {
        key += '%@'
        pattern += '%(?:@|ll[dui]|l?[dfui]|l?f|lf)'
      }
    }
    return { key, formatPattern: `^${pattern}$` }
  }

  // ---------- resource references (Android R.string.x, Compose Res.string.x)

  resources() {
    const spec = this.preset.resources
    if (!spec) return
    const { tokens } = this
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (token.type !== 'identifier' || !spec.roots.includes(token.value)) {
        continue
      }
      if (
        isPunct(tokens[index - 1], '.') &&
        tokens[index - 2]?.value === 'android'
      ) {
        continue
      }
      if (
        !isPunct(tokens[index + 1], '.') ||
        !spec.types.includes(tokens[index + 2]?.value) ||
        !isPunct(tokens[index + 3], '.') ||
        tokens[index + 4]?.type !== 'identifier'
      ) {
        continue
      }
      this.addUsage(token, {
        key: tokens[index + 4].value,
        plural: tokens[index + 2].value === 'plurals',
        // R.array is as often an integer-array as a string-array: checked
        // when the catalog has it, never reported missing
        optional: tokens[index + 2].value === 'array',
        kind: 'resource',
      })
    }
    for (let index = 0; index < tokens.length; index += 1) {
      if (
        tokens[index].type === 'identifier' &&
        tokens[index].value === 'getIdentifier' &&
        isPunct(tokens[index + 1], '(')
      ) {
        this.addDynamic(tokens[index], null, 'resource looked up by name')
      }
    }
  }

  // ---------- Flutter: generated getters and easy_localization

  accessors() {
    const spec = this.preset.accessors
    if (!spec) return
    const { tokens } = this
    const bindings = new Set()
    const member = cursor => {
      let next = cursor
      while (isPunct(tokens[next], '!') || isPunct(tokens[next], '?')) next += 1
      if (
        tokens[next]?.type === 'punct' &&
        SEPARATORS.has(tokens[next].value) &&
        tokens[next + 1]?.type === 'identifier'
      ) {
        return tokens[next + 1]
      }
      return null
    }
    const record = token => {
      if (token && !spec.ignoredMembers.includes(token.value)) {
        this.addUsage(token, { key: token.value, kind: 'accessor' })
      }
    }
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (token.type !== 'identifier') continue
      // AppLocalizations.of(context)!.key, or a variable bound to it
      if (
        spec.classes.includes(token.value) &&
        isPunct(tokens[index + 1], '.') &&
        tokens[index + 2]?.value === 'of' &&
        isPunct(tokens[index + 3], '(')
      ) {
        const { end } = readArguments(tokens, index + 3)
        const found = member(end + 1)
        if (found) record(found)
        else if (
          isPunct(tokens[index - 1], '=') &&
          tokens[index - 2]?.type === 'identifier'
        ) {
          bindings.add(tokens[index - 2].value)
        }
        continue
      }
      // S.current.key, context.l10n.key
      if (
        spec.classes.includes(token.value) &&
        isPunct(tokens[index + 1], '.') &&
        tokens[index + 2]?.value === 'current'
      ) {
        record(member(index + 3))
        continue
      }
      if (
        spec.getters.includes(token.value) &&
        isPunct(tokens[index - 1], '.')
      ) {
        const found = member(index + 1)
        if (found) record(found)
        else if (
          isPunct(tokens[index - 3], '=') &&
          tokens[index - 4]?.type === 'identifier'
        ) {
          bindings.add(tokens[index - 4].value)
        }
      }
    }
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]
      if (
        token.type === 'identifier' &&
        bindings.has(token.value) &&
        !isPunct(tokens[index - 1], '.') &&
        !isPunct(tokens[index + 1], '=')
      ) {
        record(member(index + 1))
      }
    }
  }

  receiverCalls() {
    const spec = this.preset.receiverCalls
    if (!spec) return
    const { tokens } = this
    for (let index = 0; index < tokens.length - 2; index += 1) {
      const token = tokens[index]
      if (token.type !== 'string' || !isPunct(tokens[index + 1], '.')) continue
      const method = tokens[index + 2]
      if (
        method.type !== 'identifier' ||
        !spec.methods.includes(method.value)
      ) {
        continue
      }
      if (token.value === null) this.addDynamic(token, patternOf([token]))
      else {
        this.addUsage(token, {
          key: token.value,
          plural: method.value === 'plural',
          kind: 'call',
        })
      }
    }
  }

  extract() {
    this.calls()
    this.swiftTyped()
    this.resources()
    this.accessors()
    this.receiverCalls()
    return { usages: this.usages, dynamic: this.dynamic }
  }
}

export function extractTokens({
  file,
  source,
  language,
  preset,
  lineOffset = 0,
  constants = null,
}) {
  return new TokenFileExtractor({
    file,
    source,
    language,
    preset,
    lineOffset,
    constants,
  }).extract()
}

// Ruby's lazy lookup: `t('.title')` resolves against the template's path, or
// against the controller and action it is called from.
export function railsLazyPrefix(file, source, offset) {
  const view = /(?:^|\/)app\/views\/(.+?)\/_?([^/.]+)(?:\.[^/]+)*$/u.exec(file)
  if (view) return `${view[1].replace(/\//gu, '.')}.${view[2]}`
  const owner =
    /(?:^|\/)app\/(?:controllers\/(.+)_controller|mailers\/(.+))\.rb$/u.exec(
      file,
    )
  if (!owner) return null
  const before = source.slice(0, offset)
  const definitions = [...before.matchAll(/^\s*def\s+([a-z_][\w?!]*)/gmu)]
  const action = definitions.at(-1)?.[1]
  if (!action) return null
  return `${(owner[1] ?? owner[2]).replace(/\//gu, '.')}.${action}`
}

export { arrayLiteral, labelled, positional }

const TYPE_KEYWORDS = new Set([
  'class',
  'enum',
  'extension',
  'interface',
  'module',
  'object',
  'struct',
])

// String constants a codebase defines, by bare name and by `Type.name`:
// `static let appTitle = "APP_TITLE"`, `const val TITLE = "title"`,
// `TITLE = _("Title")` excluded, only plain literals count.
export function collectConstants(source, language, constants = new Map()) {
  const tokens = tokenize(source, language)
  const types = []
  let depth = 0
  let pendingType = null
  const remember = (name, value) => {
    if (!constants.has(name)) constants.set(name, new Set())
    constants.get(name).add(value)
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (
      token.type === 'identifier' &&
      TYPE_KEYWORDS.has(token.value) &&
      tokens[index + 1]?.type === 'identifier'
    ) {
      pendingType = tokens[index + 1].value
    } else if (isPunct(token, '{')) {
      depth += 1
      if (pendingType) {
        types.push({ name: pendingType, depth })
        pendingType = null
      }
    } else if (isPunct(token, '}')) {
      if (types.at(-1)?.depth === depth) types.pop()
      depth -= 1
    } else if (
      isPunct(token, '=') &&
      !isPunct(tokens[index + 1], '=') &&
      !isPunct(tokens[index - 1], '=') &&
      !isPunct(tokens[index - 1], '!')
    ) {
      const value = tokens[index + 1]
      const after = tokens[index + 2]
      if (value?.type !== 'string' || value.value === null) continue
      if (
        after &&
        !(
          after.type === 'punct' && [';', ',', '}', ')'].includes(after.value)
        ) &&
        continuesOnSameLine(tokens, source, index + 1, index + 2)
      ) {
        continue
      }
      // the name is the identifier before `=`, skipping a `: Type` annotation
      let cursor = index - 1
      if (
        tokens[cursor]?.type === 'identifier' &&
        isPunct(tokens[cursor - 1], ':') &&
        tokens[cursor - 2]?.type === 'identifier'
      ) {
        cursor -= 2
      }
      const name = tokens[cursor]
      if (name?.type !== 'identifier') continue
      // only what reads as a constant: declared with let/val/const/final, or
      // named in UPPER_CASE (Python, Ruby, PHP); a local `type = 'home'` is not
      const keyword = tokens[cursor - 1]
      const declared =
        keyword?.type === 'identifier' &&
        ['const', 'final', 'let', 'val', 'static'].includes(keyword.value)
      const shouting =
        /^[A-Z][A-Z\d_]*$/u.test(name.value) && /[A-Z]/u.test(name.value)
      if (
        !declared &&
        !shouting &&
        !(language === 'ruby' && /^[A-Z]/u.test(name.value))
      ) {
        continue
      }
      remember(name.value, value.value)
      const owner = types.at(-1)
      if (owner) remember(`${owner.name}.${name.value}`, value.value)
    }
  }
  return constants
}

// A literal followed on the same line by more expression (`"a" + b`) is not a
// constant; one followed by a line break is.
function continuesOnSameLine(tokens, source, valueIndex, afterIndex) {
  return !source
    .slice(tokens[valueIndex].end, tokens[afterIndex].start)
    .includes('\n')
}
