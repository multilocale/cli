#!/usr/bin/env node
/* Copyright 2013 - 2026 Waiterio LLC */

// Measures how often `multilocale missing` is right, on open-source codebases
// whose catalogs serve as ground truth, and on the Multilocale examples when
// run inside the monorepo. Nothing a corpus contains is ever executed: it is
// fetched at its pinned commit, read and scored.
//
//   node evaluation/evaluate.js [corpus…] [--details] [--json report.json]
//                               [--corpora ~/.cache/multilocale-missing-evaluation]

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import listSourceFiles from '../missing/listSourceFiles.js'
import { loadLocalReference } from '../missing/references.js'
import scan from '../missing/scan.js'
import compare from './compare.js'
import corpora from './corpora.js'

const argumentsList = process.argv.slice(2)
const option = name => {
  const index = argumentsList.indexOf(name)
  return index === -1 ? null : argumentsList[index + 1]
}
const cache =
  option('--corpora') ??
  path.join(os.homedir(), '.cache', 'multilocale-missing-evaluation')
const jsonOutput = option('--json')
const details = argumentsList.includes('--details')
const selected = argumentsList.filter(
  (argument, index) =>
    !argument.startsWith('--') &&
    !['--corpora', '--json'].includes(argumentsList[index - 1]),
)
const examples = path.resolve(import.meta.dirname, '../../examples')
// catalogs, documentation and build scripts mention keys without using them
const CATALOG =
  /(?:^|\/)(?:locales?|lang|translations|l10n|scripts)\/|\.(?:xcstrings|po|pot|arb|json|ya?ml|md)$|\/values[^/]*\//u

// A shallow, sparse fetch of exactly the pinned commit.
function checkout({ repository, commit, sparse }, directory) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: directory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  fs.mkdirSync(directory, { recursive: true })
  if (fs.existsSync(path.join(directory, '.git'))) {
    if (git('rev-parse', 'HEAD').trim() === commit) return
  } else {
    git('init', '-q')
    git('remote', 'add', 'origin', repository)
  }
  if (sparse) {
    git(
      'sparse-checkout',
      'set',
      '--no-cone',
      ...sparse.map(entry => `/${entry}`),
    )
  }
  process.stderr.write(`fetching ${repository} at ${commit.slice(0, 10)}\n`)
  git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', commit)
  git('checkout', '-q', '--detach', 'FETCH_HEAD')
}

function sourceTextOf(root, files) {
  return files
    .filter(file => !CATALOG.test(file))
    .map(file => {
      try {
        return fs.readFileSync(path.join(root, file), 'utf8')
      } catch {
        return ''
      }
    })
    .join('\n')
}

async function evaluateExamples() {
  const results = []
  if (!fs.existsSync(examples)) return results
  // the iOS example routes keys through constants and a Text(key:) wrapper,
  // which its multilocale.json would declare like this
  const overrides = {
    ios: {
      functions: [
        { preset: 'apple', callee: ['Text'], keyLabel: 'key' },
        { preset: 'apple', callee: ['*.string'], key: 0 },
      ],
    },
  }
  for (const name of [
    'nextjs',
    'remix',
    'gatsby',
    'lingui',
    'jekyll',
    'android',
    'ios',
  ]) {
    const root = path.join(examples, name)
    if (!fs.existsSync(path.join(root, 'multilocale.json'))) continue
    const config = JSON.parse(
      fs.readFileSync(path.join(root, 'multilocale.json'), 'utf8'),
    )
    const scanned = await scan({
      root,
      config: { ...config, missing: overrides[name] },
    })
    const reference = await loadLocalReference({
      root,
      files: scanned.files,
      presets: scanned.presets,
      patterns: config.paths,
    })
    const oracle = new Set(
      reference.locales.get(reference.defaultLocale).keys(),
    )
    results.push(
      compare({
        name: `example:${name}`,
        corpus: { ecosystem: name, formatAware: true },
        scanned,
        oracle,
        sourceText: sourceTextOf(root, scanned.files),
      }),
    )
  }
  return results
}

const percent = value => `${(value * 100).toFixed(1)}%`
const results = []
if (!selected.length || selected.includes('examples')) {
  results.push(...(await evaluateExamples()))
}
for (const corpus of corpora) {
  if (selected.length && !selected.includes(corpus.name)) continue
  const checkoutDirectory = path.join(
    cache,
    corpus.repository.split('/').slice(-2).join('-'),
  )
  checkout(corpus, checkoutDirectory)
  const root = path.join(checkoutDirectory, corpus.directory ?? '')
  const scanned = await scan({
    root,
    presets: corpus.presets,
    include: corpus.include,
    exclude: corpus.exclude,
  })
  const oracle = await corpus.oracleKeys(root, listSourceFiles(root))
  results.push(
    compare({
      name: corpus.name,
      corpus,
      scanned,
      oracle,
      sourceText: sourceTextOf(root, scanned.files),
    }),
  )
}

console.log(
  '| corpus | files | used keys | precision | recall | + inferred | of referenced keys | missed: literal / dynamic / implicit / not in code |',
)
console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |')
for (const result of results) {
  const { literal, dynamic, implicit, absent } = result.misses
  console.log(
    `| ${result.name} | ${result.files} | ${result.usedKeys} | ${percent(result.withInferred.precision)} | ${percent(result.strict.recall)} | ${percent(result.withInferred.recall)} | ${percent(result.withInferred.recallReferenced)} | ${literal.length} / ${dynamic.length} / ${implicit.length} / ${absent.length} |`,
  )
}
if (details) {
  for (const result of results) {
    console.log(`\n## ${result.name}`)
    for (const item of result.notInCatalog.slice(0, 20)) {
      console.log(
        `  not in catalog (${item.confidence}) ${JSON.stringify(item.key)} ${item.at}`,
      )
    }
    for (const key of result.misses.literal.slice(0, 20)) {
      console.log(`  missed literal ${JSON.stringify(key)}`)
    }
  }
}
if (jsonOutput) {
  fs.writeFileSync(jsonOutput, `${JSON.stringify(results, null, 2)}\n`)
}
