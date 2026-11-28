import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireRolePermission } from '@/lib/permission-middleware'
import { getOrganizationObject } from '@/lib/object-storage'
import { collectMaintenanceStorageKeys, isMaintenanceAttachmentKey } from '@/lib/maintenance-attachment-storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const allowedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
function hasValidSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-'
  if (contentType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (contentType === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))
  if (contentType === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || contentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  if (contentType === 'application/msword' || contentType === 'application/vnd.ms-excel') return bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
  return false
}
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRolePermission(request, 'maintenance', 'read')
    const { id } = await context.params
    const key = request.nextUrl.searchParams.get('key') || ''
    const trailer = request.nextUrl.searchParams.get('type') === 'trailer'
    const organizationId = user.organizationId || user.organizationSlug || 'primary'
    if (!isMaintenanceAttachmentKey(key, organizationId, id, trailer)) return NextResponse.json({ error: 'File not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    const record = trailer
      ? await db.trailerMaintenanceRecord.findUnique({ where: { id }, select: { attachments: true } }).catch(() => null)
      : await db.maintenanceRecord.findUnique({ where: { id }, select: { attachments: true } })
    if (!record || !collectMaintenanceStorageKeys(record.attachments).has(key)) return NextResponse.json({ error: 'File not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    const object = await getOrganizationObject(key)
    if (!allowedTypes.has(object.contentType) || !hasValidSignature(object.body, object.contentType)) return NextResponse.json({ error: 'Stored file has an unsupported or invalid type' }, { status: 415, headers: { 'Cache-Control': 'no-store' } })
    const body = new Uint8Array(object.body.byteLength)
    body.set(object.body)
    return new NextResponse(body.buffer, { headers: {
      'Content-Type': object.contentType, 'Content-Length': String(body.byteLength),
      'Content-Disposition': object.contentType.startsWith('image/') || object.contentType === 'application/pdf' ? 'inline; filename="maintenance-attachment"' : 'attachment; filename="maintenance-attachment"',
      'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not retrieve maintenance attachment' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}
