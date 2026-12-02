/* Copyright 2013 - 2026 Waiterio LLC */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { gitEnvironment } from './gitEnvironment.js'
import globToRegExp from './glob.js'

// Dependency, build and tool output directories of every ecosystem the
// presets know. They are skipped even when a repository commits them.
export const SKIPPED_DIRECTORIES = new Set([
  '.dart_tool',
  '.git',
  '.gradle',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.turbo',
  '.venv',
  '__pycache__',
  'bower_components',
  'build',
  'coverage',
  'DerivedData',
  'dist',
  'node_modules',
  'Pods',
  'target',
  'vendor',
  'venv',
])

// Files a repository tracks plus untracked ones it does not ignore, which is
// exactly what .gitignore means by "source". Outside git the directory is
// walked instead.
function listGitFiles(root) {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      {
        cwd: root,
        // the repository root is in, even when a git hook runs the scan
        env: gitEnvironment(),
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
    return output.split('\0').filter(Boolean)
  } catch {
    return null
  }
}

function walk(root, directory, files) {
  let entries = []
  try {
    entries = fs.readdirSync(path.join(root, directory), {
      withFileTypes: true,
    })
  } catch {
    return files
  }
  for (const entry of entries) {
    const relative = directory ? `${directory}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && !SKIPPED_DIRECTORIES.has(entry.name)) {
        walk(root, relative, files)
      }
    } else if (entry.isFile()) {
      files.push(relative)
    }
  }
  return files
}

const isRegularFile = file => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export default function listSourceFiles(
  root,
  { include = [], exclude = [] } = {},
) {
  const includes = include.map(globToRegExp)
  const excludes = exclude.map(globToRegExp)
  const listed = listGitFiles(root) ?? walk(root, '', [])

  return (
    listed
      .map(file => file.split(path.sep).join('/'))
      .filter(
        file =>
          !file
            .split('/')
            .slice(0, -1)
            .some(segment => SKIPPED_DIRECTORIES.has(segment)),
      )
      .filter(
        file => !includes.length || includes.some(regexp => regexp.test(file)),
      )
      .filter(file => !excludes.some(regexp => regexp.test(file)))
      // A sparse checkout lists index entries that are not on disk.
      .filter(file => isRegularFile(path.join(root, file)))
      .sort()
  )
}
