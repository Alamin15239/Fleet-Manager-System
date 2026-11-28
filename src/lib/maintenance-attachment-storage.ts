function safeSegment(value: string) {
  return value.normalize('NFKC').trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').slice(0, 100)
}
export function isMaintenanceAttachmentKey(key: string, organizationId: string, recordId: string, trailer = false): boolean {
  if (!key.startsWith('organizations/' + safeSegment(organizationId) + '/')) return false
  const segments = key.split('/')
  const moduleName = trailer ? 'trailer-maintenance-attachments' : 'maintenance-attachments'
  return segments.length === 5 && segments[2] === moduleName &&
    segments[3] === safeSegment(recordId) && Boolean(segments[4]) && !segments[4].includes('..')
}
export function collectMaintenanceStorageKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (typeof value === 'string' && value.startsWith('s3://')) keys.add(value.slice(5))
  else if (Array.isArray(value)) for (const item of value) collectMaintenanceStorageKeys(item, keys)
  else if (value && typeof value === 'object') for (const item of Object.values(value as Record<string, unknown>)) collectMaintenanceStorageKeys(item, keys)
  return keys
}
export function exposeMaintenanceStoragePointers<T>(value: T, recordId: string, trailer = false): T {
  const visit = (current: unknown): unknown => {
    if (typeof current === 'string' && current.startsWith('s3://')) {
      const query = new URLSearchParams({ key: current.slice(5), type: trailer ? 'trailer' : 'truck' })
      return `/api/maintenance/${encodeURIComponent(recordId)}/file?${query.toString()}`
    }
    if (Array.isArray(current)) return current.map(visit)
    if (current && typeof current === 'object') return Object.fromEntries(Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item)]))
    return current
  }
  return visit(value) as T
}
