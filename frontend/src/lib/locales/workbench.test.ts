import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { workbenchEn, workbenchZh } from './workbench'

describe('canonical workbench messages', () => {
  it('preserves every English and Chinese message and its ordered dictionary path', () => {
    const digest = (value: typeof workbenchEn) =>
      createHash('sha256').update(JSON.stringify(value)).digest('hex')

    expect(digest(workbenchEn)).toBe('5178121a3a955421c4f8c82c7ada389aec1918244656d6496b962aac2f84ec0e')
    expect(digest(workbenchZh)).toBe('0134ceb0661c0e8e7ea55494bb880dad2e3a272e565ccc8320f23d5c4681a660')
  })
})
