/* Copyright 2013 - 2026 Waiterio LLC */

import { tokenize } from './lexer.js'

// Swift localizes a string literal because of the type it lands in, which is
// how Xcode's extractor decides too. Without a type checker these are the
// places a declaration states the type outright.
export const LOCALIZED_TYPES = new Set([
  'DisplayRepresentation',
  'IntentDescription',
  'IntentDialog',
  'LocalizationValue',
  'LocalizedStringKey',
  'LocalizedStringResource',
  'String.LocalizationValue',
  'TypeDisplayRepresentation',
])

const OPEN = new Set(['(', '[', '{'])
const CLOSE = new Set([')', ']', '}'])
const TYPE_KEYWORDS = new Set([
  'actor',
  'class',
  'enum',
  'extension',
  'protocol',
  'struct',
])
const MODIFIERS = new Set(['any', 'inout', 'some'])
const isPunct = (token, value) =>
  token?.type === 'punct' && token.value === value

function closing(tokens, index) {
  let depth = 0
  for (let cursor = index; cursor < tokens.length; cursor += 1) {
    const token = tokens[cursor]
    if (token.type === 'punct' && OPEN.has(token.value)) depth += 1
    else if (token.type === 'punct' && CLOSE.has(token.value)) {
      depth -= 1
      if (depth === 0) return cursor
    }
  }
  return tokens.length - 1
}

function split(tokens, separator = ',') {
  const parts = []
  let current = []
  let depth = 0
  for (const token of tokens) {
    if (token.type === 'punct' && OPEN.has(token.value)) depth += 1
    if (token.type === 'punct' && CLOSE.has(token.value)) depth -= 1
    if (isPunct(token, separator) && depth === 0) {
      parts.push(current)
      current = []
    } else current.push(token)
  }
  if (current.length) parts.push(current)
  return parts
}

// The type starting at `index`, and where it ends: `LocalizedStringKey?`,
// `String.LocalizationValue`, `Binding<String>`, `[Self: DisplayRepresentation]`.
// `localized` is a single localized value; `collection` an array or
// dictionary of them.
export function readType(tokens, index) {
  let cursor = index
  for (;;) {
    if (
      tokens[cursor]?.type === 'identifier' &&
      MODIFIERS.has(tokens[cursor].value)
    ) {
      cursor += 1
    } else if (
      isPunct(tokens[cursor], '@') &&
      tokens[cursor + 1]?.type === 'identifier'
    ) {
      cursor += 2
    } else break
  }
  if (isPunct(tokens[cursor], '[')) {
    const close = closing(tokens, cursor)
    const inner = tokens.slice(cursor + 1, close)
    const [, value] = split(inner, ':')
    const element = value ?? inner
    const elementType = readType(element, 0)
    let end = close + 1
    while (isPunct(tokens[end], '?') || isPunct(tokens[end], '!')) end += 1
    return {
      end,
      localized: false,
      collection: elementType.localized && elementType.end === element.length,
    }
  }
  if (isPunct(tokens[cursor], '(')) {
    return {
      end: closing(tokens, cursor) + 1,
      localized: false,
      collection: false,
    }
  }
  const names = []
  while (tokens[cursor]?.type === 'identifier') {
    names.push(tokens[cursor].value)
    cursor += 1
    if (isPunct(tokens[cursor], '<')) {
      let depth = 0
      for (; cursor < tokens.length; cursor += 1) {
        if (isPunct(tokens[cursor], '<')) depth += 1
        else if (isPunct(tokens[cursor], '>')) {
          depth -= 1
          if (depth === 0) {
            cursor += 1
            break
          }
        }
      }
    }
    if (
      isPunct(tokens[cursor], '.') &&
      tokens[cursor + 1]?.type === 'identifier'
    ) {
      cursor += 1
    } else break
  }
  while (isPunct(tokens[cursor], '?') || isPunct(tokens[cursor], '!')) {
    cursor += 1
  }
  return {
    end: cursor,
    localized: LOCALIZED_TYPES.has(names.join('.')),
    collection: false,
  }
}

// `(_ title: LocalizedStringKey, subtitle: LocalizedStringKey? = nil)` →
// [{ position: 0 }, { label: 'subtitle' }]
function localizedParameters(parameterTokens, { enumCase = false } = {}) {
  const found = []
  let position = 0
  for (const parameter of split(parameterTokens)) {
    const colon = parameter.findIndex(token => isPunct(token, ':'))
    const names =
      colon === -1
        ? []
        : parameter.slice(0, colon).filter(token => token.type === 'identifier')
    const label = names.length ? names[0].value : null
    const unlabeled = !label || label === '_'
    if (readType(parameter, colon === -1 ? 0 : colon + 1).localized) {
      found.push(unlabeled ? { position } : { label })
    }
    if (unlabeled || (enumCase && colon === -1)) position += 1
  }
  return found
}

// Callees whose parameters are localized types, across a codebase:
// functions, initializers (called as the type), enum cases (`.invalid(…)`),
// and the memberwise initializer of a struct's localized stored properties.
export function collectLocalizedCallees(source, callees = new Map()) {
  const tokens = tokenize(source, 'swift')
  const types = []
  let depth = 0
  let pendingType = null
  const register = (names, parameter) => {
    for (const name of names) {
      callees.set(
        `${name}\u0000${parameter.label ?? `#${parameter.position}`}`,
        { callee: name, ...parameter },
      )
    }
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (
      token.type === 'identifier' &&
      TYPE_KEYWORDS.has(token.value) &&
      tokens[index + 1]?.type === 'identifier'
    ) {
      pendingType = { name: tokens[index + 1].value, kind: token.value }
      continue
    }
    if (isPunct(token, '{')) {
      depth += 1
      if (pendingType) {
        types.push({ ...pendingType, depth })
        pendingType = null
      }
      continue
    }
    if (isPunct(token, '}')) {
      if (types.at(-1)?.depth === depth) types.pop()
      depth -= 1
      continue
    }
    const owner = types.at(-1)
    const atTypeLevel = owner?.depth === depth
    if (token.value === 'func' && tokens[index + 1]?.type === 'identifier') {
      const name = tokens[index + 1].value
      let open = index + 2
      while (
        open < tokens.length &&
        !isPunct(tokens[open], '(') &&
        !isPunct(tokens[open], '{')
      ) {
        open += 1
      }
      if (!isPunct(tokens[open], '(')) continue
      for (const parameter of localizedParameters(
        tokens.slice(open + 1, closing(tokens, open)),
      )) {
        register([name, `*.${name}`], parameter)
      }
    } else if (
      token.value === 'init' &&
      owner &&
      (isPunct(tokens[index + 1], '(') || isPunct(tokens[index + 1], '?'))
    ) {
      const open = isPunct(tokens[index + 1], '(') ? index + 1 : index + 2
      for (const parameter of localizedParameters(
        tokens.slice(open + 1, closing(tokens, open)),
      )) {
        register([owner.name, `${owner.name}.init`], parameter)
      }
    } else if (
      token.value === 'case' &&
      owner?.kind === 'enum' &&
      atTypeLevel
    ) {
      // case invalid(description: LocalizedStringKey), several per line
      let cursor = index + 1
      while (tokens[cursor]?.type === 'identifier') {
        const name = tokens[cursor].value
        if (isPunct(tokens[cursor + 1], '(')) {
          const end = closing(tokens, cursor + 1)
          for (const parameter of localizedParameters(
            tokens.slice(cursor + 2, end),
            { enumCase: true },
          )) {
            register([`*.${name}`, `${owner.name}.${name}`], parameter)
          }
          cursor = end + 1
        } else cursor += 1
        if (!isPunct(tokens[cursor], ',')) break
        cursor += 1
      }
    } else if (
      (token.value === 'let' || token.value === 'var') &&
      owner?.kind === 'struct' &&
      atTypeLevel &&
      tokens[index + 1]?.type === 'identifier' &&
      isPunct(tokens[index + 2], ':')
    ) {
      // a stored property without a body is a memberwise-initializer label
      const type = readType(tokens, index + 3)
      if (type.localized && !isPunct(tokens[type.end], '{')) {
        register([owner.name], { label: tokens[index + 1].value })
      }
    }
  }
  return callees
}

export function calleeSpecs(callees) {
  const byShape = new Map()
  for (const { callee, label, position } of callees.values()) {
    const shape = label ? `label:${label}` : `position:${position}`
    if (!byShape.has(shape)) {
      byShape.set(shape, {
        callee: [],
        ...(label ? { keyLabel: label } : { key: position }),
        literalOnly: true,
        swiftInterpolation: true,
      })
    }
    byShape.get(shape).callee.push(callee)
  }
  return [...byShape.values()]
}

// The expression after `=`, up to the next declaration or closing brace.
function valueTokens(tokens, start) {
  const stop = new Set([
    'case',
    'func',
    'init',
    'let',
    'private',
    'public',
    'static',
    'var',
  ])
  const collected = []
  let depth = 0
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (
      depth === 0 &&
      ((token.type === 'identifier' && stop.has(token.value)) ||
        isPunct(token, '}') ||
        isPunct(token, ';') ||
        isPunct(token, '@'))
    ) {
      break
    }
    if (token.type === 'punct' && OPEN.has(token.value)) depth += 1
    if (token.type === 'punct' && CLOSE.has(token.value)) depth -= 1
    collected.push(token)
  }
  return collected
}

function elementLiterals(element) {
  if (element.length === 1 && element[0].type === 'string') {
    return [{ tokens: element, at: element[0] }]
  }
  // .init("…") or .init(title: "…", subtitle: "…")
  const init = element.findIndex(token => token.value === 'init')
  if (init === -1 || !isPunct(element[init + 1], '(')) return []
  return split(element.slice(init + 2, closing(element, init + 1)))
    .map(argument => {
      if (isPunct(argument[1], ':')) {
        return ['subtitle', 'title'].includes(argument[0].value)
          ? argument.slice(2)
          : null
      }
      return argument
    })
    .filter(argument => argument?.length === 1 && argument[0].type === 'string')
    .map(argument => ({ tokens: argument, at: argument[0] }))
}

// `[.profile: .init(title: "Profile"), .direct: "Private"]`
function collectionLiterals(tokens, open) {
  const close = closing(tokens, open)
  return split(tokens.slice(open + 1, close)).flatMap(element => {
    const [key, value] = split(element, ':')
    return elementLiterals(value ?? key)
  })
}

// The string literals a body returns: after `return`, after a `case …:` or
// `default:` label, as a ternary branch, `.init("…")`, or as its single
// expression.
function returnedLiterals(tokens, open) {
  const close = closing(tokens, open)
  const found = []
  let depth = 0
  for (let index = open + 1; index < close; index += 1) {
    const token = tokens[index]
    if (
      token.type === 'punct' &&
      (token.value === '(' || token.value === '[')
    ) {
      depth += 1
    } else if (
      token.type === 'punct' &&
      (token.value === ')' || token.value === ']')
    ) {
      depth -= 1
    }
    const previous = tokens[index - 1]
    if (
      token.type === 'string' &&
      depth === 1 &&
      isPunct(previous, '(') &&
      tokens[index - 2]?.value === 'init' &&
      isPunct(tokens[index - 3], '.')
    ) {
      found.push({ tokens: [token], at: token })
      continue
    }
    if (token.type !== 'string' || depth !== 0) continue
    const returned =
      (previous.type === 'identifier' && previous.value === 'return') ||
      isPunct(previous, '?') ||
      (isPunct(previous, ':') &&
        !(
          tokens[index - 2]?.type === 'identifier' &&
          isPunct(tokens[index - 3], '(')
        )) ||
      (index === open + 1 && close === index + 1)
    if (returned) found.push({ tokens: [token], at: token })
  }
  return found
}

// Literals Swift localizes because of a declared type: `let title:
// LocalizedStringKey = "…"`, what a property or function typed to return one
// returns, the values of a `[Self: DisplayRepresentation]` dictionary, and
// later assignments to a localized variable.
export function typedLiterals(tokens) {
  const found = []
  const localizedNames = new Set()
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (
      (token.value === 'let' || token.value === 'var') &&
      tokens[index + 1]?.type === 'identifier' &&
      isPunct(tokens[index + 2], ':')
    ) {
      const type = readType(tokens, index + 3)
      if (!type.localized && !type.collection) continue
      if (type.localized) localizedNames.add(tokens[index + 1].value)
      const next = tokens[type.end]
      if (isPunct(next, '=')) {
        const value = tokens[type.end + 1]
        if (type.collection && isPunct(value, '[')) {
          found.push(...collectionLiterals(tokens, type.end + 1))
        } else if (type.localized && value) {
          found.push({ tokens: valueTokens(tokens, type.end + 1), at: value })
        }
      } else if (isPunct(next, '{')) {
        if (type.collection) {
          const close = closing(tokens, type.end)
          const bracket = tokens.findIndex(
            (candidate, position) =>
              position > type.end &&
              position < close &&
              isPunct(candidate, '['),
          )
          if (bracket !== -1) found.push(...collectionLiterals(tokens, bracket))
        } else {
          found.push(...returnedLiterals(tokens, type.end))
        }
      }
    } else if (
      token.value === 'func' &&
      tokens[index + 1]?.type === 'identifier'
    ) {
      let open = index + 2
      while (open < tokens.length && !isPunct(tokens[open], '(')) open += 1
      const close = closing(tokens, open)
      if (!isPunct(tokens[close + 1], '->')) continue
      const type = readType(tokens, close + 2)
      if (type.localized && isPunct(tokens[type.end], '{')) {
        found.push(...returnedLiterals(tokens, type.end))
      }
    }
  }
  // `instanceFetchError = "account.add.error…"` for a variable declared
  // `var instanceFetchError: LocalizedStringKey?` in the same file
  for (let index = 1; index < tokens.length - 1; index += 1) {
    const name = tokens[index - 1]
    if (
      !isPunct(tokens[index], '=') ||
      name?.type !== 'identifier' ||
      !localizedNames.has(name.value)
    ) {
      continue
    }
    if (isPunct(tokens[index - 2], ':') || isPunct(tokens[index + 1], '=')) {
      continue
    }
    const value = tokens[index + 1]
    if (value?.type === 'string') found.push({ tokens: [value], at: value })
  }
  return found
}
