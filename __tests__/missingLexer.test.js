/* Copyright 2013 - 2026 Waiterio LLC */

// eslint-disable-next-line import-js/no-extraneous-dependencies
import { describe, expect, it } from 'vitest'

import { tokenize } from '../missing/lexer.js'

const strings = (source, language) =>
  tokenize(source, language)
    .filter(token => token.type === 'string')
    .map(token => token.value)

const kinds = (source, language) =>
  tokenize(source, language).map(token => `${token.type}:${token.value ?? ''}`)

describe('lexer', () => {
  it('rejects a language it has no rules for', () => {
    expect(() => tokenize('x', 'cobol')).toThrow('No lexer for cobol')
  })

  it('skips line, block and nested block comments', () => {
    expect(
      strings('// "no"\n/* "no" /* "nested" */ "still no" */ "yes"', 'swift'),
    ).toEqual(['yes'])
    expect(strings('/* "a" */ "b" # "c"\n', 'php')).toEqual(['b'])
    expect(strings('# "comment"\n"code"', 'python')).toEqual(['code'])
    expect(strings('=begin\n"doc"\n=end\n"code"', 'ruby')).toEqual(['code'])
  })

  it('keeps PHP attributes, which start like a comment', () => {
    expect(kinds('#[Route("/x")]', 'php')).toContain('string:/x')
  })

  it('decodes escapes', () => {
    expect(
      strings('"a\\n\\t\\"b\\\\ \\u00e9 \\x41 \\$ \\q"', 'kotlin'),
    ).toEqual(['a\n\t"b\\ é A $ \\q'])
    expect(strings('"\\u{1F600}"', 'swift')).toEqual(['😀'])
    expect(strings('"line\\\ncontinued"', 'python')).toEqual(['linecontinued'])
  })

  it('keeps Ruby and PHP single-quoted strings almost raw', () => {
    expect(strings("'it\\'s \\n'", 'ruby')).toEqual(["it's \\n"])
    expect(strings("'a\\\\b'", 'php')).toEqual(['a\\b'])
  })

  it('marks interpolated strings dynamic and keeps their parts', () => {
    const [swift] = tokenize('"Hello \\(name)!"', 'swift')
    expect(swift.value).toBeNull()
    expect(swift.parts).toEqual([
      { text: 'Hello ' },
      { expression: 'name' },
      { text: '!' },
    ])
    // oxlint-disable-next-line no-template-curly-in-string -- source text of another language, not a template
    expect(tokenize('"a ${b.c} $d"', 'kotlin')[0].parts).toEqual([
      { text: 'a ' },
      { expression: 'b.c' },
      { text: ' ' },
      { expression: 'd' },
    ])
    expect(tokenize("'x $y'", 'dart')[0].value).toBeNull()
    expect(tokenize('"x #{y}"', 'ruby')[0].value).toBeNull()
    expect(
      tokenize('"x $y {$z}"', 'php')[0].parts.filter(part => part.expression)
        .length,
    ).toBe(2)
    expect(strings('"$ 5"', 'kotlin')).toEqual(['$ 5'])
  })

  it('reads raw, triple-quoted and prefixed strings', () => {
    expect(strings("r'\\d+' '''multi\nline'''", 'dart')).toEqual([
      '\\d+',
      'multi\nline',
    ])
    expect(strings('#"raw \\(no)"# ##"x"##', 'swift')).toEqual([
      'raw \\(no)',
      'x',
    ])
    expect(strings("rb'\\x' u'u' b\"b\"", 'python')).toEqual(['\\x', 'u', 'b'])
    expect(tokenize("f'{name}'", 'python')[0].value).toBeNull()
    expect(strings("f'{{literal}}'", 'python')).toEqual(['{literal}'])
    expect(strings('"""text block"""', 'java')).toEqual(['text block'])
    // oxlint-disable-next-line no-template-curly-in-string -- source text of another language, not a template
    expect(strings('`raw ${x}`', 'go')).toEqual(['raw ${x}'])
  })

  it('strips a Swift multi-line literal to its closing indentation', () => {
    const source = 'let s = """\n    First\n      second\n    """'
    expect(strings(source, 'swift')).toEqual(['First\n  second'])
  })

  it('stops a single-line string at the end of the line', () => {
    expect(strings('"open\nnext', 'swift')).toEqual(['open'])
    expect(strings('"spans\nlines"', 'ruby')).toEqual(['spans\nlines'])
  })

  it('reads C# verbatim and interpolated strings', () => {
    expect(strings('@"C:\\path ""quoted"""', 'csharp')).toEqual([
      'C:\\path "quoted"',
    ])
    expect(tokenize('$"Hello {name}"', 'csharp')[0].value).toBeNull()
    expect(strings('$"{{braces}}"', 'csharp')).toEqual(['{braces}'])
  })

  it('reads Ruby symbols, percent literals and heredocs', () => {
    expect(kinds(':title :"a b" a ? b : c key: 1 A::B', 'ruby')).toEqual([
      'symbol:title',
      'symbol:a b',
      'identifier:a',
      'punct:?',
      'identifier:b',
      'punct::',
      'identifier:c',
      'identifier:key',
      'punct::',
      'number:1',
      'identifier:A',
      'punct:::',
      'identifier:B',
    ])
    expect(
      strings('a = %q(it (is) static)\nb = %Q[x #{y}]\nc = %(plain)', 'ruby'),
    ).toEqual(['it (is) static', null, 'plain'])
    expect(kinds('a % b', 'ruby')).toEqual([
      'identifier:a',
      'punct:%',
      'identifier:b',
    ])
    const heredoc = tokenize('x = <<~EOS\n  "inside"\nEOS\ny = "after"', 'ruby')
    expect(
      heredoc
        .filter(token => token.type === 'string')
        .map(token => token.value),
    ).toEqual([null, 'after'])
    expect(kinds('list << "x"', 'ruby')).toContain('string:x')
  })

  it('reads PHP heredocs and variables', () => {
    const tokens = tokenize(
      '$t = <<<EOT\n"no"\nEOT;\n$this->trans("yes")',
      'php',
    )
    expect(
      tokens.filter(token => token.type === 'string').map(token => token.value),
    ).toEqual([null, 'yes'])
    expect(kinds('$this->x', 'php')).toEqual([
      'identifier:$this',
      'punct:->',
      'identifier:x',
    ])
  })

  it('tokenizes chars, numbers, identifiers and multi-character punctuation', () => {
    expect(kinds("'a' 1.5 x?.y", 'kotlin')).toEqual([
      'char:',
      'number:1.5',
      'identifier:x',
      'punct:?.',
      'identifier:y',
    ])
    expect(kinds('valid? save!', 'ruby')).toEqual([
      'identifier:valid?',
      'identifier:save!',
    ])
    expect(kinds('a$b', 'java')).toEqual(['identifier:a$b'])
  })
})
