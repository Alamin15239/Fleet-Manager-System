function safeSegment(value: string) {
  return value.normalize('NFKC').trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').slice(0, 100)
}
export function isJobCardShareObjectKey(key: string, organizationId: string, jobCardId: string): boolean {
  if (!key.startsWith('organizations/' + safeSegment(organizationId) + '/')) return false
  const segments = key.split('/')
  return segments.length === 5 && ['job-card-attachments', 'job-card-signatures'].includes(segments[2]) &&
    segments[3] === safeSegment(jobCardId) && Boolean(segments[4]) && !segments[4].includes('..')
}
export function collectJobCardStorageKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (typeof value === 'string' && value.startsWith('s3://')) keys.add(value.slice(5))
  else if (Array.isArray(value)) for (const item of value) collectJobCardStorageKeys(item, keys)
  else if (value && typeof value === 'object') for (const item of Object.values(value as Record<string, unknown>)) collectJobCardStorageKeys(item, keys)
  return keys
}
export function exposeJobCardStoragePointers<T>(value: T, jobCardId: string, organizationSlug: string, token: string): T {
  const visit = (current: unknown): unknown => {
    if (typeof current === 'string' && current.startsWith('s3://')) {
      const query = new URLSearchParams({ token, org: organizationSlug, key: current.slice(5) })
      return `/api/public/job-cards/${encodeURIComponent(jobCardId)}/file?${query.toString()}`
    }
    if (Array.isArray(current)) return current.map(visit)
    if (current && typeof current === 'object') return Object.fromEntries(Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item)]))
    return current
  }
  return visit(value) as T
}
export function exposePrivateJobCardStoragePointers<T>(value: T, jobCardId: string): T {
  const visit = (current: unknown): unknown => {
    if (typeof current === 'string' && current.startsWith('s3://')) {
      const query = new URLSearchParams({ key: current.slice(5) })
      return `/api/job-cards/${encodeURIComponent(jobCardId)}/file?${query.toString()}`
    }
    if (Array.isArray(current)) return current.map(visit)
    if (current && typeof current === 'object') return Object.fromEntries(Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item)]))
    return current
  }
  return visit(value) as T
}

export function restorePrivateJobCardStoragePointers<T>(value: T, jobCardId: string): T {
  const expectedPath = `/api/job-cards/${encodeURIComponent(jobCardId)}/file`
  const visit = (current: unknown): unknown => {
    if (typeof current === 'string' && current.startsWith(expectedPath + '?')) {
      try {
        const key = new URL(current, 'https://fleet-manager.invalid').searchParams.get('key')
        return key ? `s3://${key}` : current
      } catch {
        return current
      }
    }
    if (Array.isArray(current)) return current.map(visit)
    if (current && typeof current === 'object') return Object.fromEntries(Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item)]))
    return current
  }
  return visit(value) as T
}
