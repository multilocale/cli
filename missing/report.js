/* Copyright 2013 - 2026 Waiterio LLC */

const LIMIT = 50

const where = locations => {
  const [first] = locations
  const more = locations.length > 1 ? ` (+${locations.length - 1})` : ''
  return `${first.file}:${first.line}${more}`
}

const label = item =>
  `${item.namespace ? `${item.namespace}:` : ''}${JSON.stringify(item.key)}`

export function formatReport(
  report,
  { all = false, listDynamic = false, project = null } = {},
) {
  const lines = []
  const take = list => (all ? list : list.slice(0, LIMIT))
  const rest = list =>
    !all && list.length > LIMIT
      ? [`  … and ${list.length - LIMIT} more (--all lists them)`]
      : []
  const { reference } = report
  const source =
    reference.source === 'cdn'
      ? `published dictionaries, revision ${reference.revision}`
      : 'local translation files'
  lines.push(
    reference.source === 'none'
      ? `${project ? `${project}: ` : ''}nothing to compare: the files use no keys`
      : `${project ? `${project}: ` : ''}compared with ${source}, ${reference.locales.length} locales, source ${reference.defaultLocale}`,
    `Scanned ${report.scanned} files with ${report.presets.join(', ')}: ${report.usages} usages of ${report.keys} keys, ${report.dynamic.length} built at runtime`,
    '',
  )

  const missing = report.missing
  lines.push(`Missing from the project (${missing.length})`)
  for (const item of take(missing)) {
    lines.push(
      `  ${label(item)}  ${where(item.locations)}${item.confidence === 'inferred' ? '  [inferred from a dynamic call]' : ''}`,
    )
  }
  lines.push(...rest(missing), '')

  lines.push(`Not translated in every locale (${report.partial.length})`)
  for (const item of take(report.partial)) {
    const gaps = Object.keys(item.pluralGaps)
    const parts = []
    if (item.missingLocales.length) {
      const sample = item.missingLocales.slice(0, 8).join(', ')
      parts.push(
        `missing in ${item.missingLocales.length} (${sample}${item.missingLocales.length > 8 ? ', …' : ''})`,
      )
    }
    if (gaps.length) parts.push(`plural forms missing in ${gaps.length}`)
    lines.push(
      `  ${label(item)}  ${parts.join('; ')}  ${where(item.locations)}`,
    )
  }
  lines.push(...rest(report.partial), '')

  if (report.accepted) {
    const baselineName = report.baselineFile
      ? report.baselineFile.split(/[/\\]/u).pop()
      : 'the baseline'
    const count =
      report.accepted.missing.length + report.accepted.partial.length
    lines.push(`Accepted in ${baselineName}: ${count}`, '')
    if (report.stale?.length) {
      lines.push(
        `No longer found, remove from ${baselineName} (${report.stale.length})`,
      )
      for (const id of take(report.stale)) lines.push(`  ${JSON.stringify(id)}`)
      lines.push(...rest(report.stale), '')
    }
  }

  if (listDynamic) {
    lines.push(`Keys built at runtime (${report.dynamic.length})`)
    for (const site of take(report.dynamic)) {
      lines.push(
        `  ${site.file}:${site.line}  ${site.code.replace(/\s+/gu, ' ')}${site.pattern ? `  ~ ${site.pattern}` : ''}`,
      )
    }
    lines.push(...rest(report.dynamic), '')
  } else if (report.dynamic.length) {
    lines.push(
      `${report.dynamic.length} keys are built at runtime and could not be checked (--dynamic lists them)`,
      '',
    )
  }

  if (report.unused) {
    lines.push(
      `In the project but not found in the code (${report.unused.length})`,
    )
    for (const key of take(report.unused)) {
      lines.push(`  ${JSON.stringify(key)}`)
    }
    lines.push(...rest(report.unused), '')
  }
  if (report.errors?.length) {
    lines.push(`Files that could not be parsed (${report.errors.length})`)
    for (const error of take(report.errors)) lines.push(`  ${error}`)
    lines.push('')
  }
  return lines.join('\n')
}
