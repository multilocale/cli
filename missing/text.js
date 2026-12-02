/* Copyright 2013 - 2026 Waiterio LLC */

// Line and column of a UTF-16 offset, through a precomputed index of line
// starts so a file with thousands of usages is not rescanned for each one.
export function createLocator(source, lineOffset = 0) {
  const starts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') starts.push(index + 1)
  }
  return offset => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (starts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return { line: low + 1 + lineOffset, column: offset - starts[low] + 1 }
  }
}

const NAMED_ENTITIES = {
  amp: '&',
  apos: "'",
  bull: '•',
  copy: '©',
  gt: '>',
  hellip: '…',
  laquo: '«',
  ldquo: '“',
  lsquo: '‘',
  lt: '<',
  mdash: '—',
  middot: '·',
  nbsp: ' ',
  ndash: '–',
  quot: '"',
  raquo: '»',
  rarr: '→',
  rdquo: '”',
  reg: '®',
  rsquo: '’',
  times: '×',
  trade: '™',
}

// JSX text keeps its HTML character references in the AST; the string React
// renders, and that a library takes as its message, has them decoded.
export function decodeEntities(value) {
  return value.replace(
    /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/giu,
    (match, decimal, hex, name) => {
      if (decimal) return String.fromCodePoint(Number(decimal))
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
      return NAMED_ENTITIES[name] ?? match
    },
  )
}

// Babel's rule for JSX text, which React and every JSX-reading extractor
// follow: lines are trimmed where they meet a line break, blank lines drop,
// and the remaining lines join with one space.
export function cleanJsxText(raw) {
  const lines = raw.replace(/\t/gu, ' ').split(/\r\n|\n|\r/u)
  let lastNonEmptyLine = 0
  lines.forEach((line, index) => {
    if (/[^ ]/u.test(line)) lastNonEmptyLine = index
  })
  let result = ''
  lines.forEach((line, index) => {
    let trimmed = line
    if (index !== 0) trimmed = trimmed.replace(/^ +/u, '')
    if (index !== lines.length - 1) trimmed = trimmed.replace(/ +$/u, '')
    if (trimmed) {
      result += index === lastNonEmptyLine ? trimmed : `${trimmed} `
    }
  })
  return decodeEntities(result)
}

export const escapeRegExp = value =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
