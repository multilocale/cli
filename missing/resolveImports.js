/* Copyright 2013 - 2026 Waiterio LLC */

import fs from 'node:fs'
import path from 'node:path'

const EXTENSIONS = [
  '',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.vue',
  '.svelte',
]

const isFile = file => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function withExtensions(base) {
  for (const extension of EXTENSIONS) {
    if (isFile(base + extension)) return base + extension
  }
  for (const extension of EXTENSIONS.slice(1)) {
    const index = path.join(base, `index${extension}`)
    if (isFile(index)) return index
  }
  // `import './a.js'` written for a TypeScript source
  if (/\.js$/u.test(base)) {
    for (const extension of ['.ts', '.tsx']) {
      if (isFile(base.replace(/\.js$/u, extension))) {
        return base.replace(/\.js$/u, extension)
      }
    }
  }
  return null
}

function exportTarget(exportsField, subpath) {
  if (!exportsField) return null
  if (typeof exportsField === 'string') {
    return subpath === '.' ? exportsField : null
  }
  const pick = target => {
    if (typeof target === 'string') return target
    if (Array.isArray(target)) return target.map(pick).find(Boolean) ?? null
    if (target && typeof target === 'object') {
      for (const condition of [
        'import',
        'browser',
        'module',
        'default',
        'require',
        'node',
      ]) {
        if (condition in target) {
          const picked = pick(target[condition])
          if (picked) return picked
        }
      }
    }
    return null
  }
  const keys = Object.keys(exportsField)
  if (!keys.every(key => key.startsWith('.'))) {
    return subpath === '.' ? pick(exportsField) : null
  }
  if (subpath in exportsField) return pick(exportsField[subpath])
  for (const key of keys) {
    const star = key.indexOf('*')
    if (star === -1) continue
    const prefix = key.slice(0, star)
    const suffix = key.slice(star + 1)
    if (subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
      const match = subpath.slice(prefix.length, subpath.length - suffix.length)
      return pick(exportsField[key])?.replace(/\*/gu, match) ?? null
    }
  }
  return null
}

// Resolves an import the way Node and bundlers find first-party code: a
// relative path, or a package under node_modules whose real location is
// inside the repository (a workspace link), never a third-party package.
export function resolveImport(specifier, fromFile, repositoryRoot) {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    return withExtensions(path.resolve(path.dirname(fromFile), specifier))
  }
  if (/^[a-z]+:/u.test(specifier)) return null
  const parts = specifier.split('/')
  const name = specifier.startsWith('@')
    ? parts.slice(0, 2).join('/')
    : parts[0]
  const subpath = parts.slice(specifier.startsWith('@') ? 2 : 1).join('/')
  for (
    let directory = path.dirname(fromFile);
    ;
    directory = path.dirname(directory)
  ) {
    const candidate = path.join(directory, 'node_modules', name)
    if (fs.existsSync(candidate)) {
      let real
      try {
        real = fs.realpathSync(candidate)
      } catch {
        return null
      }
      if (
        !real.startsWith(repositoryRoot + path.sep) ||
        real.split(path.sep).includes('node_modules')
      ) {
        return null
      }
      let manifest = {}
      try {
        manifest = JSON.parse(
          fs.readFileSync(path.join(real, 'package.json'), 'utf8'),
        )
      } catch {
        // a directory without a manifest still resolves by path
      }
      const target = exportTarget(
        manifest.exports,
        subpath ? `./${subpath}` : '.',
      )
      if (target) return withExtensions(path.join(real, target))
      if (subpath) return withExtensions(path.join(real, subpath))
      return withExtensions(
        path.join(real, manifest.module || manifest.main || 'index'),
      )
    }
    if (
      directory === path.dirname(directory) ||
      directory === path.dirname(repositoryRoot)
    ) {
      return null
    }
  }
}
