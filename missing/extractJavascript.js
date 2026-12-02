/* Copyright 2013 - 2026 Waiterio LLC */

import { createHash } from 'node:crypto'
import path from 'node:path'

import { cleanJsxText, createLocator } from './text.js'

let parser

// oxc-parser is a native module that needs Node ^20.19 or >=22.12, while the
// rest of the CLI runs on 18, so it is loaded only when JavaScript is scanned.
export async function loadParser() {
  if (!parser) {
    try {
      parser = await import('oxc-parser')
    } catch (error) {
      throw new Error(
        `Scanning JavaScript needs the oxc-parser package and Node.js ^20.19 or >=22.12 (running ${process.version}): ${error.message}`,
      )
    }
  }
  return parser
}

const LANGUAGES = { '.cts': 'ts', '.mts': 'ts', '.ts': 'ts', '.tsx': 'tsx' }
const FUNCTION_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
])
const ITERATORS = new Set([
  'every',
  'filter',
  'find',
  'flatMap',
  'forEach',
  'map',
  'some',
])
const MAX_COMBINATIONS = 64
const LANGUAGE_NAME = /^(?:lang|language|languageCode|lng|locale|localeCode)$/iu

function mentionsLanguage(node) {
  const current = unwrap(node)
  if (!current) return false
  switch (current.type) {
    case 'Identifier':
      return LANGUAGE_NAME.test(current.name)
    case 'MemberExpression':
      return !current.computed && LANGUAGE_NAME.test(current.property.name)
    case 'LogicalExpression':
      return mentionsLanguage(current.left) || mentionsLanguage(current.right)
    case 'ConditionalExpression':
      return (
        mentionsLanguage(current.consequent) ||
        mentionsLanguage(current.alternate)
      )
    default:
      return false
  }
}

const TRANSLATOR_NAMES = new Set([
  '$t',
  '$tc',
  '_',
  'formatMessage',
  't',
  'tc',
  'translate',
])
// i18n libraries whose `useTranslation` or `Trans` mean something else than
// the active preset's, when a file imports them by name.
const KNOWN_LIBRARIES = [
  '@lingui/core',
  '@lingui/macro',
  '@lingui/react',
  '@multilocale/react',
  'i18next',
  'next-i18next',
  'next-intl',
  'react-i18next',
  'react-intl',
  'use-intl',
  'vue-i18n',
]
const UNIT_SEPARATOR = '\u001F'

const unwrap = node => {
  let current = node
  while (
    current &&
    (current.type === 'AwaitExpression' ||
      current.type === 'ChainExpression' ||
      current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression')
  ) {
    current =
      current.type === 'AwaitExpression' ? current.argument : current.expression
  }
  return current
}

// The dotted name of a callee: `t`, `i18n.t`, `this.props.t`,
// `getTranslation().t`. An object it cannot name becomes `*`.
export function calleePath(node) {
  const current = unwrap(node)
  if (!current) return null
  if (current.type === 'Identifier') return current.name
  if (current.type === 'ThisExpression') return 'this'
  if (current.type === 'MemberExpression' && !current.computed) {
    const object = calleePath(current.object) ?? '*'
    return `${object}.${current.property.name}`
  }
  if (current.type === 'CallExpression') {
    const callee = calleePath(current.callee)
    return callee ? `${callee}()` : null
  }
  return null
}

// `t` matches only `t`; `i18n.t` also matches `this.props.i18n.t`; `*.t`
// matches any member call named `t`.
export function matchesCallee(callee, patterns) {
  if (!callee) return false
  return patterns.some(pattern => {
    if (pattern.startsWith('*.')) return callee.endsWith(pattern.slice(1))
    return (
      callee === pattern ||
      (pattern.includes('.') && callee.endsWith(`.${pattern}`))
    )
  })
}

const stringValue = node => {
  const current = unwrap(node)
  if (!current) return null
  if (current.type === 'Literal' && typeof current.value === 'string') {
    return current.value
  }
  if (current.type === 'TemplateLiteral' && current.expressions.length === 0) {
    return current.quasis[0].value.cooked ?? current.quasis[0].value.raw
  }
  return null
}

const propertyName = property => {
  if (property.type !== 'Property' || property.computed) return null
  if (property.key.type === 'Identifier') return property.key.name
  if (property.key.type === 'Literal') return String(property.key.value)
  return null
}

const objectProperty = (objectNode, name) => {
  const current = unwrap(objectNode)
  if (current?.type !== 'ObjectExpression') return null
  return (
    current.properties.find(property => propertyName(property) === name) ?? null
  )
}

const objectString = (objectNode, name) => {
  const property = objectProperty(objectNode, name)
  return property ? stringValue(property.value) : null
}

export function linguiMessageId(message, context = '') {
  return createHash('sha256')
    .update(`${message}${UNIT_SEPARATOR}${context || ''}`)
    .digest('base64')
    .slice(0, 6)
}

// formatjs's default `[sha512:contenthash:base64:6]` id for a descriptor that
// has none.
export function formatjsMessageId(defaultMessage, description) {
  const content = description
    ? `${defaultMessage}#${typeof description === 'string' ? description : JSON.stringify(description)}`
    : defaultMessage
  return createHash('sha512').update(content).digest('base64').slice(0, 6)
}

// What a template literal or a lingui tagged template becomes as an ICU
// message: identifiers keep their names, anything else is positional.
function templateMessage(quasis, expressions, source) {
  let positional = 0
  let message = ''
  quasis.forEach((quasi, index) => {
    message += quasi.value.cooked ?? quasi.value.raw
    const expression = expressions[index]
    if (expression) {
      const current = unwrap(expression)
      if (current.type === 'Identifier') message += `{${current.name}}`
      else if (
        current.type === 'CallExpression' &&
        source.isLinguiChoice(current)
      ) {
        message += source.linguiChoice(current)
      } else {
        message += `{${positional}}`
        positional += 1
      }
    }
  })
  return message
}

function collectConstants(program, visitorKeys) {
  const constants = new Map()
  const remember = (name, node) => {
    if (!constants.has(name)) constants.set(name, [])
    constants.get(name).push(node)
  }
  const visit = node => {
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (!node || typeof node.type !== 'string') return
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.init
    ) {
      const init = unwrap(node.init)
      if (
        stringValue(init) !== null ||
        init.type === 'ObjectExpression' ||
        init.type === 'ArrayExpression' ||
        init.type === 'ConditionalExpression' ||
        (init.type === 'CallExpression' &&
          ['defineMessages', 'defineMessage', 'Object.freeze'].includes(
            calleePath(init.callee),
          ))
      ) {
        remember(node.id.name, init)
      }
    }
    for (const key of visitorKeys[node.type] || []) visit(node[key])
  }
  visit(program)
  return constants
}

class JavascriptFileExtractor {
  constructor({
    file,
    source,
    presets,
    visitorKeys,
    lineOffset = 0,
    sharedScope,
  }) {
    this.file = file
    this.source = source
    this.presets = presets
    this.visitorKeys = visitorKeys
    this.locate = createLocator(source, lineOffset)
    this.usages = []
    this.dynamic = []
    this.scopes = [sharedScope ?? new Map()]
    this.imports = new Map()
    this.propertyStrings = new Map()
    this.constants = new Map()
    this.moduleRequests = []
    this.wrappers = []
    this.assignments = new Map()
    this.nestedChoices = new Set()
    this.sharedFacts = null
  }

  // ---------- bookkeeping

  location(node) {
    return { file: this.file, ...this.locate(node.start) }
  }

  bind(name, binding) {
    this.scopes[this.scopes.length - 1].set(name, binding)
  }

  lookup(name) {
    for (let index = this.scopes.length - 1; index >= 0; index -= 1) {
      const binding = this.scopes[index].get(name)
      if (binding) return binding
    }
    return null
  }

  addUsage(node, preset, usage) {
    this.usages.push({
      preset: preset.name,
      confidence: 'static',
      kind: 'call',
      ...usage,
      ...this.location(node),
    })
  }

  addDynamic(node, preset, pattern, reason) {
    this.dynamic.push({
      preset: preset.name,
      pattern: pattern || null,
      code: this.source.slice(node.start, Math.min(node.end, node.start + 80)),
      reason,
      ...this.location(node),
    })
  }

  importedFrom(name) {
    return this.imports.get(name) ?? null
  }

  // A factory or macro counts when its name is imported from one of the
  // preset's modules, or not imported at all (a global or a local wrapper).
  // A name counts unless it is imported from a library of another preset:
  // apps re-export `useTranslation` and `Trans` from wrappers of their own
  // (`@/i18n/client`), and those still mean this preset.
  fromPreset(name, preset, modules) {
    const source = this.importedFrom(name)
    if (!source || !modules?.length) return true
    const matches = module =>
      source === module || source.startsWith(`${module}/`)
    if (modules.some(matches)) return true
    return (
      !this.presets.some(
        other => other !== preset && other.modules?.some(matches),
      ) && !KNOWN_LIBRARIES.some(matches)
    )
  }

  // ---------- static string resolution

  // Every string an expression can evaluate to, as far as one file shows it.
  // `inferred` marks values guessed from same-file data rather than proven.
  resolve(node, depth = 0) {
    const current = unwrap(node)
    if (!current || depth > 6) return { values: [], complete: false }
    const literal = stringValue(current)
    if (literal !== null) return { values: [literal], complete: true }

    switch (current.type) {
      case 'TemplateLiteral': {
        const parts = [current.quasis[0].value.cooked ?? '']
        let complete = true
        current.expressions.forEach((expression, index) => {
          const resolved = this.resolve(expression, depth + 1)
          const tail = current.quasis[index + 1].value.cooked ?? ''
          if (resolved.complete && resolved.values.length) {
            parts.splice(
              0,
              parts.length,
              ...this.combine(
                parts,
                resolved.values.map(value => value + tail),
              ),
            )
          } else {
            complete = false
            parts.splice(
              0,
              parts.length,
              ...parts.map(part => `${part}*${tail}`),
            )
          }
        })
        return complete
          ? { values: parts, complete: true }
          : { values: [], complete: false, patterns: parts }
      }
      case 'BinaryExpression': {
        if (current.operator !== '+') return { values: [], complete: false }
        const left = this.resolve(current.left, depth + 1)
        const right = this.resolve(current.right, depth + 1)
        if (left.complete && right.complete) {
          return {
            values: this.combine(left.values, right.values),
            complete: true,
            inferred: left.inferred || right.inferred,
          }
        }
        // each side keeps its own outline: 'prefix.' + x + '.suffix'
        const part = side =>
          side.complete && side.values.length === 1
            ? side.values[0]
            : (side.patterns?.[0] ?? '*')
        return {
          values: [],
          complete: false,
          patterns: [`${part(left)}${part(right)}`.replace(/\*+/gu, '*')],
        }
      }
      case 'ConditionalExpression':
        return this.union([
          this.resolve(current.consequent, depth + 1),
          this.resolve(current.alternate, depth + 1),
        ])
      case 'LogicalExpression': {
        const right = this.resolve(current.right, depth + 1)
        const left = this.resolve(current.left, depth + 1)
        return this.union(
          left.complete
            ? [left, right]
            : [right, { ...left, values: [], complete: false }],
        )
      }
      case 'Identifier': {
        const binding = this.lookup(current.name)
        // a parameter shadows a module constant of the same name
        if (binding?.kind === 'parameter') {
          return { values: [], complete: false }
        }
        if (binding?.kind === 'iteration') {
          return {
            values: binding.values,
            complete: binding.values.length > 0,
            inferred: true,
          }
        }
        const constants = this.constants.get(current.name)
        // `let name = 'New'; if (edit) name = 'Edit'`: every literal the
        // variable is assigned is a candidate, and none of them certain
        const assigned = this.assignments.get(current.name)
        if (constants || assigned) {
          return this.union([
            ...(constants || []).map(constant =>
              this.resolve(constant, depth + 1),
            ),
            ...(assigned || []).map(value => ({
              values: [value],
              complete: false,
              inferred: true,
            })),
          ])
        }
        return { values: [], complete: false }
      }
      case 'MemberExpression':
        return this.resolveMember(current, depth)
      default:
        return { values: [], complete: false }
    }
  }

  resolveMember(node, depth) {
    const object = unwrap(node.object)
    if (!node.computed) {
      const name = node.property.name
      if (object.type === 'Identifier') {
        const binding = this.lookup(object.name)
        if (binding?.kind === 'iteration') {
          const values = binding.objects
            .map(element => objectString(element, name))
            .filter(value => value !== null)
          if (values.length) return { values, complete: true, inferred: true }
        }
        const constants = this.constants.get(object.name) || []
        const values = constants
          .map(constant => objectString(constant, name))
          .filter(value => value !== null)
        if (values.length) return { values, complete: true }
      }
      // Last resort, and labelled as such: the strings this file assigns to a
      // property of the same name (`label: 'Whole tooth'` for t(option.label)).
      const sameName = this.propertyStrings.get(name)
      if (sameName?.length) {
        return {
          values: [...new Set(sameName)],
          complete: true,
          inferred: true,
        }
      }
      return { values: [], complete: false }
    }
    if (object.type === 'Identifier') {
      const constants = this.constants.get(object.name) || []
      const values = constants.flatMap(constant =>
        this.containerStrings(constant),
      )
      if (values.length) {
        return { values: [...new Set(values)], complete: true, inferred: true }
      }
    }
    return { values: [], complete: false }
  }

  containerStrings(node) {
    const current = unwrap(node)
    if (current?.type === 'ObjectExpression') {
      return current.properties
        .map(
          property =>
            property.type === 'Property' && stringValue(property.value),
        )
        .filter(value => typeof value === 'string')
    }
    if (current?.type === 'ArrayExpression') {
      return current.elements
        .map(element => stringValue(element))
        .filter(value => value !== null)
    }
    return []
  }

  combine(lefts, rights) {
    const combined = []
    for (const left of lefts) {
      for (const right of rights) {
        if (combined.length < MAX_COMBINATIONS) combined.push(left + right)
      }
    }
    return combined
  }

  union(results) {
    return {
      values: [...new Set(results.flatMap(result => result.values))],
      complete: results.every(result => result.complete),
      inferred: results.some(result => result.inferred),
      patterns: results.flatMap(result => result.patterns || []),
    }
  }

  // ---------- translator calls

  // Records the keys a translator call resolves to, or a dynamic site.
  translate(
    node,
    preset,
    keyNode,
    { namespace, prefix, options, kind = 'call', fallbackKeys = false } = {},
  ) {
    if (!keyNode) return
    const current = unwrap(keyNode)
    // A language in the key's place belongs to a function with a signature of
    // its own, `translate(language, key)` or `format(language || 'en')`: it
    // is no key, and a function handing it on is no translator.
    if (mentionsLanguage(current)) return
    if (fallbackKeys && current?.type === 'ArrayExpression') {
      const resolved = current.elements.map(element => this.resolve(element))
      const keys = resolved.flatMap(result => result.values)
      if (keys.length) {
        this.recordKeys(node, preset, keys, {
          namespace,
          prefix,
          options,
          kind,
          anyOf: true,
        })
        return
      }
    }
    if (
      current?.type === 'Identifier' &&
      /^(?:e|err|error)$/u.test(current.name)
    ) {
      this.addDynamic(node, preset, null, 'error object')
      return
    }
    if (current?.type === 'Identifier') {
      const binding = this.lookup(current.name)
      if (
        binding?.kind === 'parameter' &&
        binding.functionName &&
        !TRANSLATOR_NAMES.has(binding.functionName)
      ) {
        this.wrappers.push({
          name: binding.functionName,
          kind: binding.functionKind,
          position: binding.position,
          preset: preset.name,
        })
      }
    }
    if (preset.wrapperPass && !stringValue(current)) return
    const resolved = this.resolve(keyNode)
    if (resolved.values.length) {
      this.recordKeys(node, preset, resolved.values, {
        namespace,
        prefix,
        options,
        kind,
        inferred: resolved.inferred,
      })
    }
    if (!resolved.complete && !preset.wrapperPass) {
      this.addDynamic(
        node,
        preset,
        resolved.patterns?.[0],
        'key computed at runtime',
      )
    }
  }

  recordKeys(
    node,
    preset,
    keys,
    { namespace, prefix, options, kind, anyOf = false, inferred = false },
  ) {
    const optionValues = this.translatorOptions(preset, options)
    const usages = keys.filter(Boolean).map(rawKey => {
      let key = rawKey
      let usageNamespace = optionValues.namespace ?? namespace ?? null
      const alternatives = []
      if (
        preset.namespaceSeparator &&
        key.includes(preset.namespaceSeparator)
      ) {
        // a natural-language key with a colon may name no namespace at all
        alternatives.push(rawKey)
        const separator = key.indexOf(preset.namespaceSeparator)
        usageNamespace = key.slice(0, separator)
        key = key.slice(separator + preset.namespaceSeparator.length)
      }
      if (prefix) key = `${prefix}${preset.keySeparator ?? '.'}${key}`
      if (optionValues.context) key = `${key}_${optionValues.context}`
      return {
        key,
        namespace: usageNamespace,
        plural: optionValues.plural,
        defaultMessage: optionValues.defaultMessage ?? null,
        alternatives,
        kind,
        confidence: inferred ? 'inferred' : 'static',
      }
    })
    if (anyOf) {
      this.addUsage(node, preset, {
        ...usages[0],
        alternatives: [
          ...usages[0].alternatives,
          ...usages.slice(1).map(usage => usage.key),
        ],
      })
    } else {
      usages.forEach(usage => this.addUsage(node, preset, usage))
    }
  }

  translatorOptions(preset, options) {
    const values = { plural: false }
    const current = unwrap(options)
    if (!current) return values
    if (
      preset.secondArgument === 'plural-count' &&
      current.type !== 'ObjectExpression'
    ) {
      values.plural =
        current.type !== 'Literal' || typeof current.value === 'number'
      return values
    }
    const literal = stringValue(current)
    if (literal !== null) {
      if (preset.stringSecondArgument === 'default') {
        values.defaultMessage = literal
      }
      return values
    }
    if (current.type !== 'ObjectExpression') return values
    if (objectProperty(current, 'count')) values.plural = true
    const context = objectString(current, 'context')
    if (context && preset.contextSuffix) values.context = context
    const namespace = objectString(current, 'ns')
    if (namespace && preset.namespaceOption) values.namespace = namespace
    values.defaultMessage = objectString(current, 'defaultValue') ?? undefined
    return values
  }

  // `const { t } = useTranslation('ns', { keyPrefix })`, `const t =
  // useTranslations('Checkout')`, `const i18n = useI18n()`.
  bindFactory(declarator) {
    const init = unwrap(declarator.init)
    if (init?.type !== 'CallExpression') return
    const callee = calleePath(init.callee)
    for (const preset of this.presets) {
      for (const factory of preset.factories || []) {
        if (!matchesCallee(callee, factory.callee)) continue
        if (!this.fromPreset(callee.split('.')[0], preset, preset.modules)) {
          continue
        }
        const binding = {
          kind: 'translator',
          preset,
          namespace: this.factoryValue(init, factory.namespace),
          prefix: this.factoryValue(init, factory.prefix),
        }
        const id = declarator.id
        if (id.type === 'Identifier') {
          this.bind(
            id.name,
            factory.returns === 'object'
              ? {
                  ...binding,
                  kind: 'translatorObject',
                  members: factory.members,
                }
              : binding,
          )
        } else if (id.type === 'ObjectPattern') {
          for (const property of id.properties) {
            const name =
              property.type === 'Property' ? propertyName(property) : null
            if (
              name &&
              (factory.members || ['t']).includes(name) &&
              property.value.type === 'Identifier'
            ) {
              this.bind(property.value.name, binding)
            }
          }
        } else if (
          id.type === 'ArrayPattern' &&
          id.elements[0]?.type === 'Identifier'
        ) {
          this.bind(id.elements[0].name, binding)
        }
        return
      }
    }
  }

  factoryValue(call, spec) {
    if (!spec) return null
    const argument = call.arguments[spec.arg]
    if (!argument) return null
    const literal = stringValue(argument)
    if (literal !== null) return spec.property && !spec.string ? null : literal
    if (
      Array.isArray(spec.arrayFirst) ||
      unwrap(argument).type === 'ArrayExpression'
    ) {
      const first = unwrap(argument).elements?.[0]
      const value = first ? stringValue(first) : null
      if (value !== null) return value
    }
    return spec.property ? objectString(argument, spec.property) : null
  }

  // ---------- macros, descriptors and components

  isLinguiChoice(node) {
    const callee = calleePath(node.callee)
    return (
      this.linguiPreset &&
      ['plural', 'select', 'selectOrdinal'].includes(callee)
    )
  }

  linguiChoice(node) {
    const callee = calleePath(node.callee)
    const [value, forms] = node.arguments
    const name = unwrap(value)?.type === 'Identifier' ? unwrap(value).name : '0'
    const kind = callee === 'selectOrdinal' ? 'selectordinal' : callee
    const branches = (unwrap(forms)?.properties || [])
      .map(property => {
        const key = propertyName(property)
        const branch = stringValue(property.value) ?? ''
        return key
          ? `${/^\d+$/u.test(key) ? `=${key}` : key} {${branch}}`
          : null
      })
      .filter(Boolean)
      .join(' ')
    return `{${name}, ${kind}, ${branches}}`
  }

  linguiDescriptor(node, preset, descriptor) {
    const id = objectString(descriptor, 'id')
    const message = objectString(descriptor, 'message')
    const context = objectString(descriptor, 'context')
    if (id || message) {
      this.addUsage(node, preset, {
        key: id ?? linguiMessageId(message, context ?? ''),
        alternatives: id || !message ? [] : [message],
        defaultMessage: message,
        context,
        comment: objectString(descriptor, 'comment'),
        kind: 'macro',
      })
    } else {
      this.addDynamic(
        node,
        preset,
        null,
        'descriptor without a static id or message',
      )
    }
  }

  formatjsDescriptor(node, preset, descriptor) {
    const current = unwrap(descriptor)
    if (current?.type !== 'ObjectExpression') return false
    const id = objectString(current, 'id')
    const defaultMessage = objectString(current, 'defaultMessage')
    const description = objectString(current, 'description')
    if (!id && !defaultMessage) {
      this.addDynamic(node, preset, null, 'descriptor without a static id')
      return true
    }
    this.addUsage(node, preset, {
      key: id ?? formatjsMessageId(defaultMessage, description),
      defaultMessage,
      comment: description,
      kind: 'descriptor',
    })
    return true
  }

  handleTaggedTemplate(node) {
    const preset = this.linguiPreset
    if (!preset) return
    for (const expression of node.quasi.expressions) {
      if (unwrap(expression)?.type === 'CallExpression') {
        this.nestedChoices.add(unwrap(expression))
      }
    }
    const tag = calleePath(node.tag)
    if (
      !['t', 'msg', 'defineMessage', 'i18n.t'].includes(tag) &&
      !matchesCallee(tag, ['*.t'])
    ) {
      return
    }
    if (
      tag === 't' &&
      !this.fromPreset('t', preset, preset.modules) &&
      !this.lookup('t')?.lingui
    ) {
      return
    }
    const message = templateMessage(
      node.quasi.quasis,
      node.quasi.expressions,
      this,
    )
    this.addUsage(node, preset, {
      key: linguiMessageId(message),
      alternatives: [message],
      defaultMessage: message,
      kind: 'macro',
    })
  }

  handleCall(node) {
    const callee = calleePath(node.callee)
    const [first, second] = node.arguments

    // lingui macros and runtime lookups
    const lingui = this.linguiPreset
    if (lingui) {
      if (
        ['t', 'msg', 'defineMessage'].includes(callee) &&
        unwrap(first)?.type === 'ObjectExpression'
      ) {
        this.linguiDescriptor(node, lingui, first)
        return
      }
      if (
        ['plural', 'select', 'selectOrdinal'].includes(callee) &&
        this.fromPreset(callee, lingui, lingui.modules) &&
        !this.nestedChoices.has(node)
      ) {
        const message = this.linguiChoice(node)
        this.addUsage(node, lingui, {
          key: linguiMessageId(message),
          alternatives: [message],
          defaultMessage: message,
          kind: 'macro',
        })
        return
      }
      if (matchesCallee(callee, ['i18n._']) && first) {
        const current = unwrap(first)
        if (current.type === 'ObjectExpression') {
          this.linguiDescriptor(node, lingui, current)
        } else if (stringValue(current) !== null) {
          this.addUsage(node, lingui, {
            key: stringValue(current),
            kind: 'call',
          })
        }
        // a reference to a message defined elsewhere is extracted there
        return
      }
    }

    // formatjs descriptors
    for (const preset of this.presets) {
      const descriptors = preset.descriptors
      if (!descriptors) continue
      if (matchesCallee(callee, descriptors.collections)) {
        for (const property of unwrap(first)?.properties || []) {
          if (property.type === 'Property') {
            this.formatjsDescriptor(property, preset, property.value)
          }
        }
        return
      }
      if (matchesCallee(callee, descriptors.single)) {
        // formatMessage(messages.save) points at a descriptor extracted where
        // it is defined, so only an inline literal is a usage here.
        this.formatjsDescriptor(node, preset, first)
        return
      }
    }

    // translators bound by a factory
    const target = unwrap(node.callee)
    if (target.type === 'Identifier') {
      const binding = this.lookup(target.name)
      if (binding?.kind === 'translator') {
        if (binding.preset.lingui) {
          // useLingui()'s `_`: a descriptor, an id, or a msg`…` defined
          // (and extracted) elsewhere
          const current = unwrap(first)
          if (current?.type === 'ObjectExpression') {
            this.linguiDescriptor(node, binding.preset, current)
          } else if (stringValue(current) !== null) {
            this.addUsage(node, binding.preset, { key: stringValue(current) })
          }
          return
        }
        this.translate(node, binding.preset, first, {
          namespace: binding.namespace,
          prefix: binding.prefix,
          options: second,
          fallbackKeys: binding.preset.fallbackKeys,
        })
        return
      }
    }
    if (target.type === 'MemberExpression' && !target.computed) {
      const object = unwrap(target.object)
      const method = target.property.name
      if (object.type === 'Identifier') {
        const binding = this.lookup(object.name)
        if (binding?.kind === 'translator') {
          if (binding.preset.methods?.includes(method)) {
            this.translate(node, binding.preset, first, {
              namespace: binding.namespace,
              prefix: binding.prefix,
              options: second,
            })
          }
          return
        }
        if (
          binding?.kind === 'translatorObject' &&
          (binding.members || []).includes(method)
        ) {
          this.translate(node, binding.preset, first, {
            namespace: binding.namespace,
            prefix: binding.prefix,
            options: second,
          })
          return
        }
      }
    }

    // plain translator functions
    for (const preset of this.presets) {
      for (const fn of preset.functions || []) {
        if (!matchesCallee(callee, fn.callee)) continue
        if (fn.ignore) return
        // a wrapper named like a console method is not console.error()
        if (preset.wrapperPass && callee.startsWith('console.')) return
        this.translate(node, preset, node.arguments[fn.key ?? 0], {
          options: node.arguments[fn.options ?? 1],
          fallbackKeys: preset.fallbackKeys,
        })
        return
      }
    }
  }

  jsxName(node) {
    if (node.type === 'JSXIdentifier') return node.name
    if (node.type === 'JSXMemberExpression') {
      return `${this.jsxName(node.object)}.${node.property.name}`
    }
    if (node.type === 'JSXNamespacedName') {
      return `${node.namespace.name}:${node.name.name}`
    }
    return null
  }

  attribute(element, name) {
    return element.openingElement.attributes.find(
      attribute =>
        attribute.type === 'JSXAttribute' &&
        this.jsxName(attribute.name) === name,
    )
  }

  attributeString(element, name) {
    const attribute = this.attribute(element, name)
    if (!attribute?.value) return null
    if (attribute.value.type === 'Literal') return attribute.value.value
    if (attribute.value.type === 'JSXExpressionContainer') {
      return stringValue(attribute.value.expression)
    }
    return null
  }

  attributeExpression(element, name) {
    const attribute = this.attribute(element, name)
    if (attribute?.value?.type === 'JSXExpressionContainer') {
      return attribute.value.expression
    }
    return attribute?.value ?? null
  }

  // react-i18next's nodesToString: text as written, `{{name}}` objects, basic
  // HTML nodes kept, any other element as `<index>…</index>`.
  i18nextChildren(children) {
    const compiled = this.compiledChildren(children)
    let result = ''
    compiled.forEach((child, index) => {
      if (typeof child === 'string') {
        result += child
      } else if (child.type === 'JSXExpressionContainer') {
        const expression = unwrap(child.expression)
        const literal = stringValue(expression)
        if (literal !== null) result += literal
        else if (
          expression.type === 'ObjectExpression' &&
          expression.properties[0]
        ) {
          const name = propertyName(expression.properties[0])
          result += `{{${name}}}`
        } else if (expression.type === 'Identifier') {
          result += `{{${expression.name}}}`
        }
      } else if (child.type === 'JSXElement') {
        const name = this.jsxName(child.openingElement.name)
        const basic =
          ['br', 'strong', 'i', 'p'].includes(name) &&
          child.openingElement.attributes.length === 0 &&
          this.compiledChildren(child.children).every(
            grandchild => typeof grandchild === 'string',
          )
        const inner = this.i18nextChildren(child.children)
        if (basic) {
          result += child.openingElement.selfClosing
            ? `<${name}/>`
            : `<${name}>${inner}</${name}>`
        } else result += `<${index}>${inner}</${index}>`
      } else if (child.type === 'JSXFragment') {
        result += this.i18nextChildren(child.children)
      }
    })
    return result
  }

  // lingui's macro: names for identifiers, positions for other expressions,
  // `<n>` for elements numbered in order of appearance.
  linguiChildren(children, counters = { element: 0, positional: 0 }) {
    let result = ''
    for (const child of this.compiledChildren(children)) {
      if (typeof child === 'string') result += child
      else if (child.type === 'JSXExpressionContainer') {
        const expression = unwrap(child.expression)
        const literal = stringValue(expression)
        if (literal !== null) result += literal
        else if (expression.type === 'Identifier') {
          result += `{${expression.name}}`
        } else if (expression.type === 'TemplateLiteral') {
          result += templateMessage(
            expression.quasis,
            expression.expressions,
            this,
          )
        } else if (expression.type === 'JSXElement') {
          result += this.linguiChildren([expression], counters)
        } else {
          result += `{${counters.positional}}`
          counters.positional += 1
        }
      } else if (child.type === 'JSXElement') {
        const name = this.jsxName(child.openingElement.name)
        if (['Plural', 'Select', 'SelectOrdinal'].includes(name)) {
          result += this.linguiChoiceElement(child)
        } else {
          const index = counters.element
          counters.element += 1
          result +=
            child.openingElement.selfClosing || child.children.length === 0
              ? `<${index}/>`
              : `<${index}>${this.linguiChildren(child.children, counters)}</${index}>`
        }
      } else if (child.type === 'JSXFragment') {
        result += this.linguiChildren(child.children, counters)
      }
    }
    return result
  }

  linguiChoiceElement(element) {
    const name = this.jsxName(element.openingElement.name)
    const value = unwrap(this.attributeExpression(element, 'value'))
    const variable = value?.type === 'Identifier' ? value.name : '0'
    const kind = name === 'SelectOrdinal' ? 'selectordinal' : name.toLowerCase()
    const branches = element.openingElement.attributes
      .filter(attribute => attribute.type === 'JSXAttribute')
      .map(attribute => this.jsxName(attribute.name))
      .filter(
        attributeName =>
          !['value', 'id', 'comment', 'context', 'render', 'offset'].includes(
            attributeName,
          ),
      )
      .map(attributeName => {
        const text = this.attributeString(element, attributeName) ?? ''
        const selector = attributeName.startsWith('_')
          ? `=${attributeName.slice(1)}`
          : attributeName
        return `${selector} {${text}}`
      })
      .join(' ')
    return `{${variable}, ${kind}, ${branches}}`
  }

  // React's children after JSX compilation: cleaned text, no empty
  // expressions, entities decoded.
  compiledChildren(children) {
    return children
      .map(child => {
        if (child.type === 'JSXText') return cleanJsxText(child.value)
        if (
          child.type === 'JSXExpressionContainer' &&
          child.expression.type === 'JSXEmptyExpression'
        ) {
          return null
        }
        return child
      })
      .filter(child => child !== null && child !== '')
  }

  handleElement(node) {
    const name = this.jsxName(node.openingElement.name)
    for (const preset of this.presets) {
      for (const component of preset.components || []) {
        if (component.name !== name) continue
        if (!this.fromPreset(name, preset, preset.modules)) continue
        this.componentUsage(node, preset, component)
        return
      }
    }
  }

  componentUsage(node, preset, component) {
    const explicit = component.key
      ? this.attributeString(node, component.key)
      : null
    const id = component.id ? this.attributeString(node, component.id) : null
    const context = component.context
      ? this.attributeString(node, component.context)
      : null
    const comment = component.comment
      ? this.attributeString(node, component.comment)
      : null
    let defaultMessage = component.defaultMessage
      ? this.attributeString(node, component.defaultMessage)
      : null
    if (defaultMessage === null && component.children === 'i18next') {
      defaultMessage = this.i18nextChildren(node.children) || null
    }
    if (defaultMessage === null && component.children === 'lingui') {
      defaultMessage = ['Plural', 'Select', 'SelectOrdinal'].includes(
        component.name,
      )
        ? this.linguiChoiceElement(node)
        : this.linguiChildren(node.children).trim() || null
    }

    let key = explicit ?? id
    const alternatives = []
    if (!key && component.hash === 'lingui' && defaultMessage) {
      key = linguiMessageId(defaultMessage, context ?? '')
      alternatives.push(defaultMessage)
    }
    if (!key && component.hash === 'formatjs' && defaultMessage) {
      key = formatjsMessageId(defaultMessage, comment)
    }
    if (!key && component.children === 'i18next') key = defaultMessage

    if (!key) {
      const keyExpression = component.key
        ? this.attributeExpression(node, component.key)
        : null
      if (keyExpression) {
        this.translate(node, preset, keyExpression, { kind: 'component' })
      } else if (component.key || component.id) {
        this.addDynamic(node, preset, null, 'component without a static key')
      }
      return
    }

    const namespaceAttribute = component.namespace
      ? this.attributeString(node, component.namespace)
      : null
    const translator = this.attributeExpression(node, 't')
    const binding =
      translator && unwrap(translator).type === 'Identifier'
        ? this.lookup(unwrap(translator).name)
        : null
    let namespace = namespaceAttribute ?? binding?.namespace ?? null
    if (
      preset.namespaceSeparator &&
      key.includes(preset.namespaceSeparator) &&
      explicit
    ) {
      const separator = key.indexOf(preset.namespaceSeparator)
      namespace = key.slice(0, separator)
      key = key.slice(separator + preset.namespaceSeparator.length)
    }
    if (binding?.prefix && explicit) {
      key = `${binding.prefix}${preset.keySeparator ?? '.'}${key}`
    }
    this.addUsage(node, preset, {
      key,
      alternatives,
      namespace,
      context,
      comment,
      defaultMessage,
      plural: Boolean(component.count && this.attribute(node, component.count)),
      kind: 'component',
    })
  }

  // ---------- traversal

  // The name a function is called by: its own, the variable, property,
  // method or class field it is assigned to.
  functionName(node, parent) {
    if (node.id?.name) return node.id.name
    if (
      parent?.type === 'VariableDeclarator' &&
      parent.init === node &&
      parent.id.type === 'Identifier'
    ) {
      return parent.id.name
    }
    if (
      (parent?.type === 'Property' ||
        parent?.type === 'MethodDefinition' ||
        parent?.type === 'PropertyDefinition') &&
      parent.value === node &&
      !parent.computed
    ) {
      return (
        parent.key.name ??
        (typeof parent.key.value === 'string' ? parent.key.value : null)
      )
    }
    if (parent?.type === 'AssignmentExpression' && parent.right === node) {
      return calleePath(parent.left)?.split('.').at(-1) ?? null
    }
    return null
  }

  enterFunction(node, parent) {
    const scope = new Map()
    this.scopes.push(scope)
    const functionName = this.functionName(node, parent)
    const functionKind =
      node.type === 'FunctionDeclaration' ||
      parent?.type === 'VariableDeclarator'
        ? 'function'
        : 'method'
    for (const [position, parameter] of node.params.entries()) {
      const target =
        parameter.type === 'AssignmentPattern' ? parameter.left : parameter
      if (target.type === 'Identifier') {
        scope.set(target.name, {
          kind: 'parameter',
          functionName,
          functionKind,
          position,
        })
      } else if (target.type === 'ObjectPattern') {
        for (const property of target.properties) {
          const value =
            property.type === 'Property' ? property.value : property.argument
          const name =
            value?.type === 'AssignmentPattern' ? value.left?.name : value?.name
          if (name) scope.set(name, { kind: 'parameter' })
        }
      }
    }
    // `items.map(item => t(item.label))` over an array literal this file
    // defines: the callback's parameter takes the array's elements.
    if (
      parent?.type === 'CallExpression' &&
      parent.arguments[0] === node &&
      unwrap(parent.callee)?.type === 'MemberExpression' &&
      ITERATORS.has(unwrap(parent.callee).property?.name)
    ) {
      const elements = this.arrayElements(unwrap(parent.callee).object)
      const parameter = node.params[0]
      if (elements.length && parameter) {
        const values = elements
          .map(element => stringValue(element))
          .filter(value => value !== null)
        const objects = elements.filter(
          element => unwrap(element)?.type === 'ObjectExpression',
        )
        if (parameter.type === 'Identifier') {
          scope.set(parameter.name, { kind: 'iteration', values, objects })
        } else if (parameter.type === 'ArrayPattern') {
          // FEATURES.map(([title, description]) => …) over an array of tuples
          parameter.elements.forEach((element, position) => {
            if (element?.type !== 'Identifier') return
            const tupleValues = elements
              .map(tuple =>
                unwrap(tuple)?.type === 'ArrayExpression'
                  ? stringValue(unwrap(tuple).elements[position])
                  : null,
              )
              .filter(value => value !== null)
            scope.set(element.name, {
              kind: 'iteration',
              values: tupleValues,
              objects: [],
            })
          })
        } else if (parameter.type === 'ObjectPattern') {
          for (const property of parameter.properties) {
            const name =
              property.type === 'Property' ? propertyName(property) : null
            if (name && property.value.type === 'Identifier') {
              const propertyValues = objects
                .map(object => objectString(object, name))
                .filter(value => value !== null)
              scope.set(property.value.name, {
                kind: 'iteration',
                values: propertyValues,
                objects: [],
              })
            }
          }
        }
      }
    }
  }

  arrayElements(node) {
    const current = unwrap(node)
    if (current?.type === 'ArrayExpression') {
      return current.elements.filter(Boolean)
    }
    if (current?.type === 'Identifier') {
      return (this.constants.get(current.name) || [])
        .filter(constant => unwrap(constant).type === 'ArrayExpression')
        .flatMap(constant => unwrap(constant).elements.filter(Boolean))
    }
    return []
  }

  collect(program) {
    this.constants = collectConstants(program, this.visitorKeys)
    for (const [name, nodes] of this.sharedFacts?.constants ?? []) {
      if (!this.constants.has(name)) this.constants.set(name, nodes)
    }
    for (const [name, values] of this.sharedFacts?.propertyStrings ?? []) {
      this.propertyStrings.set(name, [
        ...(this.propertyStrings.get(name) ?? []),
        ...values,
      ])
    }
    this.linguiPreset = this.presets.find(preset => preset.lingui) ?? null
    const visit = (node, parent) => {
      if (Array.isArray(node)) {
        for (const child of node) visit(child, parent)
        return
      }
      if (!node || typeof node.type !== 'string') return
      if (node.type === 'ImportDeclaration') {
        this.moduleRequests.push(node.source.value)
        for (const specifier of node.specifiers) {
          this.imports.set(specifier.local.name, node.source.value)
        }
      } else if (
        (node.type === 'ExportNamedDeclaration' ||
          node.type === 'ExportAllDeclaration') &&
        node.source
      ) {
        this.moduleRequests.push(node.source.value)
      } else if (
        node.type === 'ImportExpression' &&
        stringValue(node.source) !== null
      ) {
        this.moduleRequests.push(stringValue(node.source))
      } else if (
        node.type === 'AssignmentExpression' &&
        node.operator === '=' &&
        node.left.type === 'Identifier' &&
        stringValue(node.right)
      ) {
        if (!this.assignments.has(node.left.name)) {
          this.assignments.set(node.left.name, [])
        }
        this.assignments.get(node.left.name).push(stringValue(node.right))
      } else if (node.type === 'Property' && !node.computed) {
        const name = propertyName(node)
        const value = stringValue(node.value)
        if (name && value !== null) {
          if (!this.propertyStrings.has(name)) {
            this.propertyStrings.set(name, [])
          }
          this.propertyStrings.get(name).push(value)
        }
      }
      for (const key of this.visitorKeys[node.type] || []) {
        visit(node[key], node)
      }
    }
    visit(program, null)
  }

  extract(program) {
    this.collect(program)
    const visit = (node, parent) => {
      if (Array.isArray(node)) {
        for (const child of node) visit(child, parent)
        return
      }
      if (!node || typeof node.type !== 'string') return
      const isFunction = FUNCTION_TYPES.has(node.type)
      if (isFunction) this.enterFunction(node, parent)
      if (node.type === 'VariableDeclarator' && node.init) {
        this.bindFactory(node)
      } else if (node.type === 'CallExpression') this.handleCall(node)
      else if (node.type === 'TaggedTemplateExpression') {
        this.handleTaggedTemplate(node)
      } else if (node.type === 'JSXElement') this.handleElement(node)
      for (const key of this.visitorKeys[node.type] || []) {
        visit(node[key], node)
      }
      if (isFunction) this.scopes.pop()
    }
    visit(program, null)
    return {
      usages: this.usages,
      dynamic: this.dynamic,
      imports: this.moduleRequests,
      wrappers: this.wrappers,
      facts: {
        propertyStrings: this.propertyStrings,
        constants: this.constants,
      },
    }
  }
}

// `<script>` blocks of a Vue, Svelte or Astro component, with the line they
// start on so findings point into the original file.
export function scriptBlocks(source) {
  const blocks = []
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/giu
  for (const match of source.matchAll(pattern)) {
    const attributes = match[1]
    const content = match[2]
    const start = match.index + match[0].indexOf('>') + 1
    const lineOffset = source.slice(0, start).split('\n').length - 1
    const lang =
      /lang=["']?(tsx?)/u.exec(attributes)?.[1] === 'tsx'
        ? 'tsx'
        : /lang=["']?ts/u.test(attributes)
          ? 'ts'
          : 'jsx'
    blocks.push({ content, lineOffset, lang })
  }
  return blocks
}

export async function extractJavascript({
  file,
  source,
  presets,
  lang,
  lineOffset = 0,
  sharedScope,
  sharedFacts = null,
}) {
  const oxc = await loadParser()
  const result = oxc.parseSync(file, source, {
    lang: lang ?? LANGUAGES[path.extname(file)] ?? 'jsx',
    sourceType: 'module',
  })
  if (result.errors.length && !result.program.body.length) {
    return {
      usages: [],
      dynamic: [],
      errors: [`${file}: ${result.errors[0].message}`],
    }
  }
  const extractor = new JavascriptFileExtractor({
    file,
    source,
    presets,
    visitorKeys: oxc.visitorKeys,
    lineOffset,
    sharedScope,
  })
  extractor.sharedFacts = sharedFacts
  return { ...extractor.extract(result.program), errors: [] }
}

// One template expression (`$t('hello')` in a Vue mustache), parsed alone.
export async function extractExpression({
  file,
  expression,
  presets,
  lineOffset,
}) {
  return extractJavascript({
    file,
    source: `(${expression}\n)`,
    presets,
    lang: 'ts',
    lineOffset,
  })
}
