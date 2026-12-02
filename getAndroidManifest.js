/* Copyright 2013 - 2024 Waiterio LLC */

import getFiles from './getFiles.js'

export default function getAndroidManifest() {
  let files = getFiles()
  files = files.filter(file => !file.includes('/build/'))
  files = files.filter(file => file.endsWith('AndroidManifest.xml'))

  // A debug source set (the dev shell installed next to production) has a
  // manifest and res directory of its own, and readdir lists it before main,
  // so download wrote the translations into app/src/debug/res.
  return files.find(file => file.includes('/src/main/')) || files[0]
}
