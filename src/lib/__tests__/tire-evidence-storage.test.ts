import { isTireEvidenceObjectKey } from '@/lib/tire-evidence-storage'

describe('tire evidence object ownership', () => {
  const key = 'organizations/org-alpha/tire-evidence/tire-1/123e4567-e89b-12d3-a456-426614174000.jpg'

  it('accepts only the matching organization and tire path', () => {
    expect(isTireEvidenceObjectKey(key, 'org-alpha', 'tire-1')).toBe(true)
  })

  it('rejects a different organization or tire', () => {
    expect(isTireEvidenceObjectKey(key, 'org-beta', 'tire-1')).toBe(false)
    expect(isTireEvidenceObjectKey(key, 'org-alpha', 'tire-2')).toBe(false)
  })

  it('rejects malformed paths and extra path segments', () => {
    expect(isTireEvidenceObjectKey('organizations/org-alpha/tire-1/file.jpg', 'org-alpha', 'tire-1')).toBe(false)
    expect(isTireEvidenceObjectKey(key + '/extra', 'org-alpha', 'tire-1')).toBe(false)
  })
})
