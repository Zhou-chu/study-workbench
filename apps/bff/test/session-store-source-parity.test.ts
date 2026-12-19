import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import * as canonical from '../../../packages/session-core/src/index.js'
import * as split from '../src/session-store.js'

const legacyPath = new URL('../../../frontend/src/lib/api/bff-session-store.ts', import.meta.url)

it('uses one session runtime and retains the legacy Next server-only boundary', () => {
  expect(split.BffSessionStore).toBe(canonical.BffSessionStore)
  expect(split.NativeCallError).toBe(canonical.NativeCallError)
  expect(split.getProcessBffSessionStore).toBe(canonical.getProcessBffSessionStore)
  expect(readFileSync(legacyPath, 'utf8').trim().split(/\r?\n/)).toEqual([
    "import 'server-only'",
    "export * from '../../../../packages/session-core/src/index'",
  ])
})
