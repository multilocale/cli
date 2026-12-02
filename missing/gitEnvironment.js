/* Copyright 2013 - 2026 Waiterio LLC */

// The variables that tie git to one repository (`git rev-parse
// --local-env-vars`). A git hook runs with them set, and a git command started
// in a subdirectory with GIT_DIR set takes that subdirectory for the top of the
// checkout: `ls-files` lists every file of the repository under names that do
// not exist there, and `rev-parse --show-toplevel` answers the subdirectory, so
// imports into the repository's other packages look like they leave it.
export const REPOSITORY_VARIABLES = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_OBJECT_DIRECTORY',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX',
  'GIT_INTERNAL_SUPER_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_COMMON_DIR',
]

// The environment for a git command that must find its repository from the
// directory it runs in.
export function gitEnvironment(environment = process.env) {
  const clean = { ...environment }
  for (const name of REPOSITORY_VARIABLES) delete clean[name]
  for (const name of Object.keys(clean)) {
    // the pairs GIT_CONFIG_COUNT numbers
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/u.test(name)) delete clean[name]
  }
  return clean
}
