#!/usr/bin/env node
// Writes the script the app's reader and preview run over a post
// (src/lib/appPage.ts and what it imports) as the one file the app keeps:
//
//   node scripts/app-page.mjs
//
// Run it after changing any of them; test/native.test.ts fails until it is.

import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))

export const APP_PAGE = `${root}native/SchierKit/Sources/SchierKit/Resources/page.js`

/// The file as it should be now.
export async function appPage() {
  const [{ output }] = await build({
    configFile: false,
    root,
    logLevel: 'error',
    resolve: { tsconfigPaths: true },
    build: { write: false, minify: false, target: 'safari26', lib: { entry: `${root}src/lib/appPage.ts`, formats: ['iife'], name: 'page' }, rolldownOptions: { output: { codeSplitting: false, comments: false } } },
  })
  return `// Made by scripts/app-page.mjs from src/lib/appPage.ts. Not edited by hand.\n${output[0].code}`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(APP_PAGE, await appPage())
  console.log(`wrote ${APP_PAGE}`)
}
