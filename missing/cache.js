/* Copyright 2013 - 2026 Waiterio LLC */

import os from 'node:os'
import path from 'node:path'

// Published dictionaries never change once a version is out, so they are kept
// by version in the user's cache directory. This module imports nothing that
// reads the environment, so a script can choose WAITERIO_ENV after loading it.
export const dictionaryCache = (environment = process.env) =>
  environment.MULTILOCALE_CACHE_DIR ||
  path.join(
    environment.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
    'multilocale',
    'dictionaries',
  )
