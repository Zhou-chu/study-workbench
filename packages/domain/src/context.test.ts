import { describe, expect, it } from 'vitest'
import type { RetrievalOptions } from '@study/contracts'
import { canDispatch, copyRetrievalOptions, freezeDispatchContext, validRetrievalOptions, type DispatchContext } from './context.js'

const context: DispatchContext = { epoch: 2, ready: true, target: { mode: 'device_sessions', apiBase: '/api', protocol: 'memory-v1' } }
const hybrid: RetrievalOptions = {
  retrieval_mode: 'hybrid', embedding_profile_id: 'profile', disclosed_profile_fingerprint: 'fingerprint',
  destination_descriptor_version: 'descriptor-v1', acknowledge_query_processing: true,
}

describe('captured dispatch target', () => {
  it('takes an immutable snapshot and drops fields outside the dispatch identity', () => {
    const input = { ...context, target: { ...context.target, displayName: 'Notebook' }, correlation: 'not-an-identity' }
    const captured = freezeDispatchContext(input)
    input.target.apiBase = '/other'
    expect(captured).toEqual(context)
    expect(Object.isFrozen(captured)).toBe(true)
    expect(Object.isFrozen(captured.target)).toBe(true)
    expect(canDispatch(captured, input)).toBe(false)
    expect(canDispatch(captured, context)).toBe(true)
  })

  it('does not dispatch until both the capture and current target are ready', () => {
    expect(canDispatch(context, null)).toBe(false)
    expect(canDispatch({ ...context, ready: false }, context)).toBe(false)
    expect(canDispatch(context, { ...context, ready: false })).toBe(false)
    expect(canDispatch(context, { ...context, epoch: 3 })).toBe(false)
  })
})

describe('retrieval options', () => {
  it('projects only defined retrieval fields without interpreting or losing an explicit false', () => {
    const input = { retrieval_mode: 'lexical' as const, acknowledge_query_processing: false, embedding_profile_id: undefined, displayName: 'Notebook' }
    const options = copyRetrievalOptions(input)
    expect(options).toEqual({ retrieval_mode: 'lexical', acknowledge_query_processing: false })
    expect(Object.isFrozen(options)).toBe(true)
  })

  it.each(['embedding_profile_id', 'disclosed_profile_fingerprint', 'destination_descriptor_version'] as const)
  ('requires nonblank %s for hybrid retrieval', key => {
    expect(validRetrievalOptions(hybrid)).toBe(true)
    expect(validRetrievalOptions({ ...hybrid, [key]: '  ' })).toBe(false)
    expect(validRetrievalOptions({ ...hybrid, [key]: undefined })).toBe(false)
  })

  it('keeps default and lexical retrieval free of hybrid acknowledgment and identity', () => {
    expect(validRetrievalOptions({})).toBe(true)
    expect(validRetrievalOptions({ retrieval_mode: 'lexical', acknowledge_query_processing: false })).toBe(true)
    expect(validRetrievalOptions({ retrieval_mode: 'lexical', acknowledge_query_processing: true })).toBe(false)
    expect(validRetrievalOptions({ retrieval_mode: 'lexical', embedding_profile_id: 'profile' })).toBe(false)
    expect(validRetrievalOptions({ ...hybrid, acknowledge_query_processing: 'true' } as unknown as RetrievalOptions)).toBe(false)
  })
})
