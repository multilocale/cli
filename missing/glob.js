/* Copyright 2013 - 2026 Waiterio LLC */

// A glob over repository-relative POSIX paths: `**` crosses directories, `*`
// and `?` stay inside one segment and `{a,b}` alternates. A pattern without a
// slash matches a basename at any depth, the way .gitignore reads it, and a
// trailing slash matches everything below that directory.
export default function globToRegExp(glob) {
  const trimmed = glob.replace(/^\.\//u, '')
  const source = trimmed.includes('/') ? trimmed : `**/${trimmed}`
  let pattern = ''
  let groups = 0

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]

    if (character === '*') {
      if (source[index + 1] === '*') {
        const segmentStart = index === 0 || source[index - 1] === '/'
        if (segmentStart && source[index + 2] === '/') {
          pattern += '(?:[^/]+/)*'
          index += 2
        } else {
          pattern += '.*'
          index += 1
        }
      } else {
        pattern += '[^/]*'
      }
    } else if (character === '?') {
      pattern += '[^/]'
    } else if (character === '{') {
      groups += 1
      pattern += '(?:'
    } else if (character === '}' && groups > 0) {
      groups -= 1
      pattern += ')'
    } else if (character === ',' && groups > 0) {
      pattern += '|'
    } else if (/[.+^$()|[\]\\]/u.test(character)) {
      pattern += `\\${character}`
    } else {
      pattern += character
    }
  }

  if (source.endsWith('/')) {
    pattern += '.*'
  }

  return new RegExp(`^${pattern}$`, 'u')
}
