import { extractS3ObjectKeys, isSafeOrganizationObjectKey } from '@/lib/storage-pointer-parser'

describe('storage pointer parsing and tenant validation', () => {
  it('extracts pointers from strings and byte columns', () => {
    const key = 'organizations/org-a/job-card-attachments/jc-1/file.pdf'
    expect(extractS3ObjectKeys('s3://' + key)).toEqual([key])
    expect(extractS3ObjectKeys(Buffer.from('s3://' + key))).toEqual([key])
  })

  it('recognizes raw object keys that were stored without the s3 scheme', () => {
    const key = 'organizations/org-a/job-card-attachments/jc-1/file.pdf'
    expect(extractS3ObjectKeys(key)).toEqual([key])
    expect(extractS3ObjectKeys(JSON.stringify({ fileUrl: key }))).toEqual([key])
    const malformed = 'organizations/org-a/module/file.pdf'
    expect(extractS3ObjectKeys(malformed)).toEqual([malformed])
    expect(isSafeOrganizationObjectKey(malformed, 'org-a')).toBe(false)
  })

  it('does not silently ignore malformed or non-organization S3 pointers', () => {
    expect(extractS3ObjectKeys('s3://wrong-bucket/file.pdf')).toEqual(['wrong-bucket/file.pdf'])
    expect(extractS3ObjectKeys('S3://wrong-bucket/file.pdf')).toEqual(['wrong-bucket/file.pdf'])
    expect(extractS3ObjectKeys('s3://')).toEqual([''])
  })

  it('rejects cross-organization, traversal, and malformed keys', () => {
    expect(isSafeOrganizationObjectKey('organizations/org-a/job-card-attachments/jc-1/file.pdf', 'org-a')).toBe(true)
    expect(isSafeOrganizationObjectKey('organizations/org-b/job-card-attachments/jc-1/file.pdf', 'org-a')).toBe(false)
    expect(isSafeOrganizationObjectKey('organizations/org-a/../jc-1/file.pdf', 'org-a')).toBe(false)
    expect(isSafeOrganizationObjectKey('organizations/org-a/file.pdf', 'org-a')).toBe(false)
  })
})
