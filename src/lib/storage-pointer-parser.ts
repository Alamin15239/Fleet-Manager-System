export function extractS3ObjectKeys(value: unknown): string[] {
  const text = ArrayBuffer.isView(value)
    ? Buffer.from(value as Uint8Array).toString('utf8')
    : typeof value === 'string'
      ? value
      : ''

  // Capture every s3:// reference, including malformed/non-organization keys.
  // The verifier must report bad pointers instead of silently overlooking them.
  const s3Pointers = (text.match(/s3:\/\/[^\s"'\x60,}\]]*/gi) || [])
    .map(pointer => pointer.slice('s3://'.length))
  const rawKeys = (text.match(/(?:^|["'\s])organizations\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+){4}/g) || [])
    .map(pointer => pointer.trim().replace(/^["']/, ''))
  return [...s3Pointers, ...rawKeys]
}

export function isSafeOrganizationObjectKey(key: string, organizationId: string): boolean {
  const segments = key.split('/')
  return segments.length === 5 &&
    segments[0] === 'organizations' &&
    segments[1] === organizationId &&
    segments.every(segment =>
      Boolean(segment) &&
      segment !== '.' &&
      segment !== '..' &&
      /^[a-zA-Z0-9._-]+$/.test(segment)
    )
}
