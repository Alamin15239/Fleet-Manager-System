import {
  collectMaintenanceStorageKeys,
  exposeMaintenanceStoragePointers,
  isMaintenanceAttachmentKey,
} from '@/lib/maintenance-attachment-storage'

describe('maintenance attachment storage', () => {
  const truckKey = 'organizations/org-a/maintenance-attachments/record-1/invoice.pdf'
  const trailerKey = 'organizations/org-a/trailer-maintenance-attachments/record-2/photo.png'

  it('restricts attachment paths to the correct tenant, record, and vehicle type', () => {
    expect(isMaintenanceAttachmentKey(truckKey, 'org-a', 'record-1')).toBe(true)
    expect(isMaintenanceAttachmentKey(trailerKey, 'org-a', 'record-2', true)).toBe(true)
    expect(isMaintenanceAttachmentKey(truckKey, 'org-b', 'record-1')).toBe(false)
    expect(isMaintenanceAttachmentKey(truckKey, 'org-a', 'record-2')).toBe(false)
    expect(isMaintenanceAttachmentKey(truckKey, 'org-a', 'record-1', true)).toBe(false)
    expect(isMaintenanceAttachmentKey('organizations/org-a/profile-images/record-1/file.png', 'org-a', 'record-1')).toBe(false)
  })

  it('collects S3 references recursively and exposes private authenticated URLs', () => {
    const attachments = [{ name: 'invoice', url: 's3://' + truckKey }]
    expect([...collectMaintenanceStorageKeys(attachments)]).toEqual([truckKey])
    const exposed = exposeMaintenanceStoragePointers(attachments, 'record-1')
    expect(exposed[0].url).toContain('/api/maintenance/record-1/file?')
    expect(exposed[0].url).toContain(encodeURIComponent(truckKey))
  })

  it('uses the trailer-specific route marker for trailer files', () => {
    const exposed = exposeMaintenanceStoragePointers(['s3://' + trailerKey], 'record-2', true)
    expect(exposed[0]).toContain('type=trailer')
  })
})
