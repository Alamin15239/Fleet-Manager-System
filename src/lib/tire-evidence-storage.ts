import { isOrganizationObjectKey } from '@/lib/object-storage'

function safeSegment(value: string) {
  return value.normalize('NFKC').trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').slice(0, 100)
}

export function isTireEvidenceObjectKey(key: string, organizationId: string, tireId: string): boolean {
  if (!isOrganizationObjectKey(key, organizationId)) return false
  const segments = key.split('/')
  return segments.length === 5 &&
    segments[2] === 'tire-evidence' &&
    segments[3] === safeSegment(tireId) &&
    Boolean(segments[4]) &&
    !segments[4].includes('..')
}
