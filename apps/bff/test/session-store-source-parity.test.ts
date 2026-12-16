import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'

const legacyPath = new URL('../../../frontend/src/lib/api/bff-session-store.ts', import.meta.url)
const splitPath = new URL('../src/session-store.ts', import.meta.url)
const serverOnlyGuard = /^import 'server-only'\r?\n/

function runtimeSource(source: string) {
  const result = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
      newLine: ts.NewLineKind.LineFeed,
    },
  })
  expect(result.diagnostics).toEqual([])
  return result.outputText.trim()
}

it('keeps the two deployed session-store runtimes identical without removing the Next server boundary', () => {
  const legacy = readFileSync(legacyPath, 'utf8')
  const split = readFileSync(splitPath, 'utf8')
  expect(legacy).toMatch(serverOnlyGuard)
  expect(split).not.toMatch(serverOnlyGuard)
  // The two builds use different optional-property typing. Compare emitted code,
  // stripping only the Next-specific guard, not arbitrary imports or statements.
  expect(runtimeSource(legacy.replace(serverOnlyGuard, ''))).toBe(runtimeSource(split))
})
