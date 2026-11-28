import {
  collectJobCardStorageKeys,
  exposeJobCardStoragePointers,
  exposePrivateJobCardStoragePointers,
  restorePrivateJobCardStoragePointers,
  isJobCardShareObjectKey,
} from '@/lib/job-card-share-storage'

describe('job-card shared storage', () => {
  const attachment = 'organizations/org-a/job-card-attachments/card-1/file-a.pdf'
  const signature = 'organizations/org-a/job-card-signatures/card-1/signature.png'

  it('accepts only this organization and job card storage paths', () => {
    expect(isJobCardShareObjectKey(attachment, 'org-a', 'card-1')).toBe(true)
    expect(isJobCardShareObjectKey(signature, 'org-a', 'card-1')).toBe(true)
    expect(isJobCardShareObjectKey(attachment, 'org-b', 'card-1')).toBe(false)
    expect(isJobCardShareObjectKey(attachment, 'org-a', 'card-2')).toBe(false)
    expect(isJobCardShareObjectKey('organizations/org-a/profile-images/card-1/file.png', 'org-a', 'card-1')).toBe(false)
  })

  it('collects only S3 pointers recursively', () => {
    expect([...collectJobCardStorageKeys({ items: [{ file: 's3://' + attachment }], signature: 's3://' + signature })])
      .toEqual([attachment, signature])
  })

  it('rewrites pointers into token-scoped public retrieval URLs', () => {
    const result = exposeJobCardStoragePointers(
      { signature: 's3://' + signature, items: [{ attachment: 's3://' + attachment }] },
      'card-1',
      'org-a',
      'share-token',
    )
    expect(result.signature).toContain('/api/public/job-cards/card-1/file?')
    expect(result.signature).toContain('token=share-token')
    expect(result.items[0].attachment).toContain(encodeURIComponent(attachment))
  })
  it('rewrites private pointers to authenticated in-app retrieval URLs', () => {
    const result = exposePrivateJobCardStoragePointers({ signature: 's3://' + signature, items: [{ attachment: 's3://' + attachment }] }, 'card-1')
    expect(result.signature).toContain('/api/job-cards/card-1/file?')
    expect(result.signature).not.toContain('token=')
    expect(result.items[0].attachment).toContain(encodeURIComponent(attachment))
  })

  it('restores private file URLs to canonical S3 pointers before saving', () => {
    const exposed = exposePrivateJobCardStoragePointers({ signature: 's3://' + signature }, 'card-1')
    expect(restorePrivateJobCardStoragePointers(exposed, 'card-1').signature).toBe('s3://' + signature)
  })
})
