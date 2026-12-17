import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import schema from '../../../contracts/v1/openapi.json'
import { matchApiRoute } from '../src/policy.js'
import { browserRoutes } from './route-corpus.js'

const examples = browserRoutes.flatMap(([methods, template]) =>
  methods.split(' ').map(method => ({ method, template })))
  .filter(({ template }) => template !== '/api/auth/web-signout-local')

describe('route source parity', () => {
  it.each(examples)('declares reviewed $method $template in OpenAPI', ({ method, template }) => {
    expect(schema.paths[template as keyof typeof schema.paths]).toHaveProperty(method.toLowerCase())
  })

  it('covers every static current apiClient operation without widening unsupported model GET', () => {
    const directory = path.join(process.cwd(), '../../frontend/src/lib/api')
    const calls: Array<[string, string]> = []
    function example(node: ts.Expression): string[] {
      if (ts.isStringLiteralLike(node)) return [node.text]
      if (ts.isConditionalExpression(node)) return [...example(node.whenTrue), ...example(node.whenFalse)]
      if (ts.isTemplateExpression(node)) {
        return node.templateSpans.reduce((values, span) => values.flatMap(value =>
          example(span.expression).map(part => value + part + span.literal.text)), [node.head.text])
      }
      return ['record:%E8%B5%84%E6%96%99']
    }
    for (const filename of readdirSync(directory).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
      const source = ts.createSourceFile(filename, readFileSync(path.join(directory, filename), 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.expression.getText(source) === 'apiClient'
          && /^(get|post|put|patch|delete|head|options)$/.test(node.expression.name.text)) {
          const argument = node.arguments[0]
          // Returned download URLs are covered by the exact download fixtures above.
          if (argument && (ts.isStringLiteralLike(argument) || ts.isTemplateExpression(argument))) {
            for (const url of example(argument)) calls.push([node.expression.name.text.toUpperCase(), `/api${url}`])
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    expect(calls.length).toBeGreaterThan(100)
    for (const [method, url] of calls) {
      if (method === 'GET' && url === '/api/models/record:%E8%B5%84%E6%96%99') {
        expect(matchApiRoute(method, url)).toBeNull() // No corresponding backend operation.
      } else {
        expect(matchApiRoute(method, url), `${method} ${url}`).not.toBeNull()
      }
    }
  })
})

it('delegates shared rules without changing either approved route surface', () => {
  const splitAdapter = readFileSync(new URL('../src/policy.ts', import.meta.url), 'utf8')
  const legacyAdapter = readFileSync(new URL('../../../frontend/src/lib/api/session-proxy-policy.ts', import.meta.url), 'utf8')
  for (const adapter of [splitAdapter, legacyAdapter]) {
    expect(adapter).toContain('packages/session-core/src/proxy-route-policy')
    expect(adapter).not.toContain('const routeDefinitions')
  }
  const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
  for (const [allowedMethods, template, kind = 'json'] of browserRoutes) {
    const example = template.replaceAll(/\{[^}]+\}/g, 'notebook-example')
    for (const method of methods) {
      const policy = matchApiRoute(method, example + '?view=compact')
      if (allowedMethods.split(' ').includes(method)) {
        expect(policy, `${method} ${example}`).toEqual({ method, template, kind, headerClass: kind })
      }
    }
  }
})
