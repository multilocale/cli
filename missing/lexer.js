/* Copyright 2013 - 2026 Waiterio LLC */

// A tokenizer for the languages the token presets read. Like xgettext it
// parses no grammar: it only knows where each language's comments and string
// literals start and end, so that a parenthesis, a quote or a call written
// inside one never reaches the call matcher.
//
// A string token has `value` when its content is static, and `parts` (text
// and interpolated expressions) either way.

export const LANGUAGES = {
  csharp: {
    line: ['//'],
    block: true,
    quotes: ['"'],
    verbatim: true,
    chars: true,
  },
  dart: {
    line: ['//'],
    block: true,
    nested: true,
    quotes: ["'", '"'],
    triple: true,
    raw: 'r',
    interpolation: 'dollar',
  },
  go: { line: ['//'], block: true, quotes: ['"'], backtick: true, chars: true },
  java: {
    line: ['//'],
    block: true,
    quotes: ['"'],
    triple: true,
    chars: true,
    dollarIdentifiers: true,
  },
  kotlin: {
    line: ['//'],
    block: true,
    nested: true,
    quotes: ['"'],
    triple: true,
    interpolation: 'dollar',
    chars: true,
  },
  php: {
    line: ['//', '#'],
    block: true,
    quotes: ["'", '"'],
    interpolation: 'php',
    heredoc: 'php',
    variables: true,
    multiline: true,
    singleQuoteEscapes: true,
  },
  python: { line: ['#'], quotes: ["'", '"'], triple: true, prefixes: true },
  ruby: {
    line: ['#'],
    quotes: ["'", '"'],
    interpolation: 'ruby',
    percent: true,
    symbols: true,
    heredoc: 'ruby',
    begin: true,
    multiline: true,
    singleQuoteEscapes: true,
  },
  swift: {
    line: ['//'],
    block: true,
    nested: true,
    quotes: ['"'],
    triple: true,
    interpolation: 'swift',
    rawHash: true,
  },
}

const IDENTIFIER_START = /[\p{L}_$]/u
const IDENTIFIER_PART = /[\p{L}\p{N}_]/u
const PUNCTUATION = ['::', '->', '?.', '!.', '=>', '**', '&.']
const ESCAPES = {
  '"': '"',
  "'": "'",
  0: '\0',
  '\\': '\\',
  $: '$',
  a: '\u0007',
  b: '\b',
  e: '\u001b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
}

function readEscape(source, index) {
  const next = source[index + 1]
  if (next === undefined) return { text: '\\', length: 1 }
  if (next === 'u' && source[index + 2] === '{') {
    const end = source.indexOf('}', index + 3)
    const code = Number.parseInt(source.slice(index + 3, end), 16)
    return {
      text: Number.isNaN(code) ? '' : String.fromCodePoint(code),
      length: end - index + 1,
    }
  }
  if (
    next === 'u' &&
    /^[\da-f]{4}$/iu.test(source.slice(index + 2, index + 6))
  ) {
    return {
      text: String.fromCharCode(
        Number.parseInt(source.slice(index + 2, index + 6), 16),
      ),
      length: 6,
    }
  }
  if (
    next === 'x' &&
    /^[\da-f]{2}$/iu.test(source.slice(index + 2, index + 4))
  ) {
    return {
      text: String.fromCharCode(
        Number.parseInt(source.slice(index + 2, index + 4), 16),
      ),
      length: 4,
    }
  }
  if (next === '\n') return { text: '', length: 2 }
  return { text: ESCAPES[next] ?? `\\${next}`, length: 2 }
}

// The index of the bracket that closes the one at `index`, skipping strings
// nested inside, so `\(a ? ")" : b)` does not end early.
function closingBracket(source, index, language) {
  const open = source[index]
  const close = { '(': ')', '[': ']', '{': '}' }[open]
  let depth = 0
  for (let cursor = index; cursor < source.length; cursor += 1) {
    const character = source[cursor]
    if (LANGUAGES[language].quotes.includes(character)) {
      cursor =
        readQuoted(source, cursor, { language, quote: character }).end - 1
    } else if (character === open) {
      depth += 1
    } else if (character === close) {
      depth -= 1
      if (depth === 0) return cursor
    }
  }
  return source.length - 1
}

const identifierEnd = (source, index) => {
  let end = index
  while (end < source.length && IDENTIFIER_PART.test(source[end])) end += 1
  return end
}

// Swift's multi-line literal starts on the line after `"""` and loses the
// closing delimiter's indentation from every line.
function swiftDedent(parts) {
  if (parts.length !== 1 || parts[0].text === undefined) return
  const lines = parts[0].text.split('\n')
  if (lines.length < 2 || lines[0].trim() !== '') return
  const indent = lines.at(-1)
  if (!/^[ \t]*$/u.test(indent)) return
  parts[0].text = lines
    .slice(1, -1)
    .map(line =>
      line.startsWith(indent) ? line.slice(indent.length) : line.trimStart(),
    )
    .join('\n')
}

// A quoted string with the language's escape and interpolation rules.
function readQuoted(
  source,
  start,
  { language, quote, raw = false, triple = false, hashes = 0 },
) {
  const config = LANGUAGES[language]
  const delimiter = (triple ? quote.repeat(3) : quote) + '#'.repeat(hashes)
  const parts = []
  let text = ''
  let index = start + hashes + (triple ? 3 : 1)
  const push = expression => {
    if (text) parts.push({ text })
    text = ''
    parts.push({ expression })
  }

  while (index < source.length) {
    if (source.startsWith(delimiter, index)) {
      index += delimiter.length
      break
    }
    const character = source[index]
    if (character === '\n' && !triple && !config.multiline) break

    const interpolationMarker = `\\${'#'.repeat(hashes)}(`
    if (
      !raw &&
      config.interpolation === 'swift' &&
      source.startsWith(interpolationMarker, index)
    ) {
      const open = index + interpolationMarker.length - 1
      const end = closingBracket(source, open, language)
      push(source.slice(open + 1, end))
      index = end + 1
    } else if (!raw && character === '\\' && hashes === 0) {
      if (config.singleQuoteEscapes && quote === "'") {
        const next = source[index + 1]
        text += next === "'" || next === '\\' ? next : `\\${next ?? ''}`
        index += 2
      } else {
        const escape = readEscape(source, index)
        text += escape.text
        index += escape.length
      }
    } else if (
      !raw &&
      config.interpolation === 'dollar' &&
      character === '$' &&
      (language === 'dart' || quote === '"')
    ) {
      if (source[index + 1] === '{') {
        const end = closingBracket(source, index + 1, language)
        push(source.slice(index + 2, end))
        index = end + 1
      } else if (/[\p{L}_]/u.test(source[index + 1] ?? '')) {
        const end = identifierEnd(source, index + 1)
        push(source.slice(index + 1, end))
        index = end
      } else {
        text += character
        index += 1
      }
    } else if (
      !raw &&
      config.interpolation === 'ruby' &&
      quote === '"' &&
      source.startsWith('#{', index)
    ) {
      const end = closingBracket(source, index + 1, language)
      push(source.slice(index + 2, end))
      index = end + 1
    } else if (
      !raw &&
      config.interpolation === 'php' &&
      quote === '"' &&
      ((character === '$' && /[\p{L}_]/u.test(source[index + 1] ?? '')) ||
        source.startsWith('{$', index))
    ) {
      const end =
        character === '{'
          ? closingBracket(source, index, language) + 1
          : identifierEnd(source, index + 1)
      push(source.slice(index, end))
      index = end
    } else {
      text += character
      index += 1
    }
  }
  if (text || !parts.length) parts.push({ text })
  if (triple && language === 'swift') swiftDedent(parts)
  const dynamic = parts.some(part => part.expression !== undefined)
  return {
    end: index,
    value: dynamic ? null : parts.map(part => part.text).join(''),
    parts,
  }
}

function readHeredoc(source, start, language) {
  if (language === 'ruby') {
    const match = /^<<([~-]?)(["'`]?)([A-Z_]\w*)\2/u.exec(source.slice(start))
    if (!match) return null
    const lineEnd = source.indexOf('\n', start)
    if (lineEnd === -1) return null
    const found = new RegExp(`^[ \\t]*${match[3]}$`, 'mu').exec(
      source.slice(lineEnd + 1),
    )
    const skipTo = found
      ? lineEnd + 1 + found.index + found[0].length
      : source.length
    return {
      end: start + match[0].length,
      skipTo,
      value: null,
      parts: [{ expression: '' }],
    }
  }
  const match = /^<<<[ \t]*(["']?)([A-Za-z_]\w*)\1\r?\n/u.exec(
    source.slice(start),
  )
  if (!match) return null
  const bodyStart = start + match[0].length
  const found = new RegExp(`^[ \\t]*${match[2]}\\b`, 'mu').exec(
    source.slice(bodyStart),
  )
  const end = found ? bodyStart + found.index + found[0].length : source.length
  return { end, value: null, parts: [{ expression: '' }] }
}

// `%` after an operand is the modulo operator, not a Ruby percent literal.
const follows = token =>
  token &&
  (token.type === 'identifier' ||
    token.type === 'number' ||
    token.type === 'string' ||
    (token.type === 'punct' && /[)\]}]/u.test(token.value)))

function readPercentLiteral(source, index) {
  const match = /^%([qQ]?)([([{<|!/])/u.exec(source.slice(index))
  if (!match) return null
  const open = match[2]
  const close = { '(': ')', '<': '>', '[': ']', '{': '}' }[open] ?? open
  let depth = 1
  let cursor = index + match[0].length
  const bodyStart = cursor
  while (cursor < source.length) {
    if (source[cursor] === '\\') {
      cursor += 2
    } else if (source[cursor] === close) {
      depth -= 1
      if (depth === 0) break
      cursor += 1
    } else {
      if (source[cursor] === open && open !== close) depth += 1
      cursor += 1
    }
  }
  const value = source.slice(bodyStart, cursor)
  const dynamic = match[1] !== 'q' && value.includes('#{')
  return {
    end: cursor + 1,
    value: dynamic ? null : value,
    parts: dynamic ? [{ expression: '' }] : [{ text: value }],
  }
}

function readVerbatim(source, index) {
  const quote = source.indexOf('"', index)
  const interpolated = source.slice(index, quote).includes('$')
  let cursor = quote + 1
  let text = ''
  let dynamic = false
  while (cursor < source.length) {
    if (source[cursor] === '"' && source[cursor + 1] === '"') {
      text += '"'
      cursor += 2
    } else if (source[cursor] === '"') {
      cursor += 1
      break
    } else if (
      interpolated &&
      (source.startsWith('{{', cursor) || source.startsWith('}}', cursor))
    ) {
      // an escaped brace in an interpolated string
      text += source[cursor]
      cursor += 2
    } else {
      if (interpolated && source[cursor] === '{') dynamic = true
      text += source[cursor]
      cursor += 1
    }
  }
  return {
    end: cursor,
    value: dynamic ? null : text,
    parts: dynamic ? [{ expression: '' }] : [{ text }],
  }
}

function readString(source, index, language, previous) {
  const config = LANGUAGES[language]
  const character = source[index]

  if (config.heredoc === 'php' && source.startsWith('<<<', index)) {
    return readHeredoc(source, index, language)
  }
  if (
    config.heredoc === 'ruby' &&
    source.startsWith('<<', index) &&
    /[~\-A-Z_'"]/u.test(source[index + 2] ?? '') &&
    !follows(previous)
  ) {
    return readHeredoc(source, index, language)
  }
  if (config.rawHash && character === '#') {
    let hashes = 0
    while (source[index + hashes] === '#') hashes += 1
    if (source[index + hashes] === '"') {
      return readQuoted(source, index, {
        language,
        quote: '"',
        triple: source.startsWith('"""', index + hashes),
        hashes,
      })
    }
    return null
  }
  if (config.prefixes && /[rbuf]/iu.test(character)) {
    const match = /^([rbuf]{1,2})(['"])/iu.exec(source.slice(index, index + 3))
    if (match && /^(?:r|u|b|f|rb|br|fr|rf)$/iu.test(match[1])) {
      const prefix = match[1].toLowerCase()
      const quoteStart = index + match[1].length
      const read = readQuoted(source, quoteStart, {
        language,
        quote: match[2],
        raw: prefix.includes('r'),
        triple: source.startsWith(match[2].repeat(3), quoteStart),
      })
      if (!prefix.includes('f')) return read
      // an f-string is static when its only braces are escaped ones
      const body = source.slice(quoteStart, read.end).replace(/\{\{|\}\}/gu, '')
      if (/\{/u.test(body) || read.value === null) {
        return { ...read, value: null, parts: [{ expression: '' }] }
      }
      const value = read.value.replace(/\{\{/gu, '{').replace(/\}\}/gu, '}')
      return { ...read, value, parts: [{ text: value }] }
    }
    return null
  }
  if (
    config.raw &&
    character === config.raw &&
    (source[index + 1] === "'" || source[index + 1] === '"')
  ) {
    const quote = source[index + 1]
    return readQuoted(source, index + 1, {
      language,
      quote,
      raw: true,
      triple: source.startsWith(quote.repeat(3), index + 1),
    })
  }
  if (
    config.verbatim &&
    /^(?:@\$?|\$@?)"/u.test(source.slice(index, index + 3))
  ) {
    return readVerbatim(source, index)
  }
  if (config.quotes.includes(character)) {
    return readQuoted(source, index, {
      language,
      quote: character,
      triple:
        Boolean(config.triple) && source.startsWith(character.repeat(3), index),
    })
  }
  if (config.backtick && character === '`') {
    const end = source.indexOf('`', index + 1)
    const value = source.slice(index + 1, end === -1 ? source.length : end)
    return {
      end: end === -1 ? source.length : end + 1,
      value,
      parts: [{ text: value }],
    }
  }
  if (config.percent && character === '%' && !follows(previous)) {
    return readPercentLiteral(source, index)
  }
  return null
}

// The first of `candidates` that `source` has at `index`.
function startsWithAny(source, candidates, index) {
  return candidates.find(candidate => source.startsWith(candidate, index))
}

export function tokenize(source, language) {
  const config = LANGUAGES[language]
  if (!config) throw new Error(`No lexer for ${language}`)
  const tokens = []
  let index = 0
  let lineStart = true

  while (index < source.length) {
    const character = source[index]
    if (character === '\n') {
      lineStart = true
      index += 1
      continue
    }
    if (character === ' ' || character === '\t' || character === '\r') {
      index += 1
      continue
    }
    if (config.begin && lineStart && source.startsWith('=begin', index)) {
      const end = source.indexOf('\n=end', index)
      index = end === -1 ? source.length : end + 5
      continue
    }
    lineStart = false

    if (
      startsWithAny(source, config.line, index) &&
      !(language === 'php' && source.startsWith('#[', index))
    ) {
      const end = source.indexOf('\n', index)
      index = end === -1 ? source.length : end
      continue
    }
    if (config.block && source.startsWith('/*', index)) {
      let depth = 1
      let cursor = index + 2
      while (cursor < source.length && depth > 0) {
        if (config.nested && source.startsWith('/*', cursor)) {
          depth += 1
          cursor += 2
        } else if (source.startsWith('*/', cursor)) {
          depth -= 1
          cursor += 2
        } else {
          cursor += 1
        }
      }
      index = cursor
      continue
    }

    const previous = tokens.at(-1)
    const string = readString(source, index, language, previous)
    if (string) {
      tokens.push({
        type: 'string',
        start: index,
        end: string.end,
        value: string.value,
        parts: string.parts,
      })
      index = string.skipTo ?? string.end
      continue
    }
    if (config.chars && character === "'") {
      let cursor = index + 1
      while (
        cursor < source.length &&
        source[cursor] !== "'" &&
        source[cursor] !== '\n'
      ) {
        cursor += source[cursor] === '\\' ? 2 : 1
      }
      tokens.push({ type: 'char', start: index, end: cursor + 1 })
      index = cursor + 1
      continue
    }
    // Ruby symbols: `:title`, `:"a b"`, but not `a ? b : c`, `key:` or `A::B`.
    if (
      config.symbols &&
      character === ':' &&
      source[index + 1] !== ':' &&
      source[index - 1] !== ':' &&
      (/[\p{L}_]/u.test(source[index + 1] ?? '') ||
        source[index + 1] === '"') &&
      !(previous?.type === 'identifier' && previous.end === index)
    ) {
      if (source[index + 1] === '"') {
        const read = readQuoted(source, index + 1, { language, quote: '"' })
        tokens.push({
          type: 'symbol',
          start: index,
          end: read.end,
          value: read.value,
        })
        index = read.end
      } else {
        let end = identifierEnd(source, index + 1)
        if (source[end] === '?' || source[end] === '!') end += 1
        tokens.push({
          type: 'symbol',
          start: index,
          end,
          value: source.slice(index + 1, end),
        })
        index = end
      }
      continue
    }
    if (IDENTIFIER_START.test(character)) {
      let end = index + 1
      while (
        end < source.length &&
        (IDENTIFIER_PART.test(source[end]) ||
          (source[end] === '$' && config.dollarIdentifiers))
      ) {
        end += 1
      }
      if (
        language === 'ruby' &&
        (source[end] === '?' || source[end] === '!') &&
        source[end + 1] !== '='
      ) {
        end += 1
      }
      tokens.push({
        type: 'identifier',
        start: index,
        end,
        value: source.slice(index, end),
      })
      index = end
      continue
    }
    if (/\d/u.test(character)) {
      let end = index + 1
      while (
        end < source.length &&
        (/[\w]/u.test(source[end]) ||
          (source[end] === '.' && /\d/u.test(source[end + 1] ?? '')))
      ) {
        end += 1
      }
      tokens.push({
        type: 'number',
        start: index,
        end,
        value: source.slice(index, end),
      })
      index = end
      continue
    }
    const value = startsWithAny(source, PUNCTUATION, index) ?? character
    tokens.push({
      type: 'punct',
      start: index,
      end: index + value.length,
      value,
    })
    index += value.length
  }
  return tokens
}
