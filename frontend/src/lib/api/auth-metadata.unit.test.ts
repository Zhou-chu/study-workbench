import { expect, it } from 'vitest'
import { parseSessionMetadata, parseWebStatus } from './auth'

const metadata = {
  generation: 0,
  refresh_expires_at: '2027-01-02T00:00:00Z',
  session_id: 'synthetic-session',
  access_expires_at: '2027-01-01T00:00:00Z',
}

const status = {
  auth_enabled: true,
  auth_mode: 'device_sessions',
  protocol_version: 1,
}

it('normalizes metadata independently of the JSON field order', () => {
  expect(parseSessionMetadata(metadata)).toEqual(metadata)
  expect(parseWebStatus({ ...status, web: { phase: 'authenticated', session: metadata } }).web.session).toEqual(metadata)
})

it('preserves an anonymous status but requires metadata for an authenticated status', () => {
  expect(parseWebStatus({ ...status, web: { phase: 'anonymous', session: null } }).web).toEqual({ phase: 'anonymous', session: null })
  expect(() => parseWebStatus({ ...status, web: { phase: 'authenticated', session: null } })).toThrow('Missing confirmed session metadata')
})

it.each([
  null,
  [metadata],
  { ...metadata, unexpected: true },
  { generation: 0, refresh_expires_at: metadata.refresh_expires_at, session_id: metadata.session_id },
  { ...metadata, session_id: '' },
  { ...metadata, session_id: 's'.repeat(81) },
  { ...metadata, access_expires_at: 'invalid date' },
  { ...metadata, refresh_expires_at: null },
  { ...metadata, refresh_expires_at: 'invalid date' },
  { ...metadata, generation: -1 },
  { ...metadata, generation: 0.5 },
  { ...metadata, generation: Number.MAX_SAFE_INTEGER + 1 },
])('rejects out-of-contract session metadata: %j', (value) => {
  expect(() => parseSessionMetadata(value)).toThrow('Invalid session metadata')
})
