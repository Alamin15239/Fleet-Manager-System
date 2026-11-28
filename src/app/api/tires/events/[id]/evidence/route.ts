import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireRolePermission } from '@/lib/permission-middleware'
import { getOrganizationObject } from '@/lib/object-storage'
import { isTireEvidenceObjectKey } from '@/lib/tire-evidence-storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const allowedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp'])

function hasValidSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-'
  if (contentType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (contentType === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))
  if (contentType === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  return false
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRolePermission(request, 'tire-management', 'read')
    const { id } = await params
    const event = await db.tireLifecycleEvent.findUnique({
      where: { id },
      select: { id: true, tireId: true, evidenceUrl: true },
    })
    if (!event?.evidenceUrl?.startsWith('s3://')) {
      return NextResponse.json({ error: 'Tire evidence not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    const tire = await db.tire.findUnique({ where: { id: event.tireId }, select: { id: true } })
    if (!tire) return NextResponse.json({ error: 'Tire evidence not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })

    const organizationId = user.organizationId || user.organizationSlug || 'primary'
    const key = event.evidenceUrl.slice(5)
    if (!isTireEvidenceObjectKey(key, organizationId, event.tireId)) {
      return NextResponse.json({ error: 'Tire evidence not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }

    const object = await getOrganizationObject(key)
    if (!allowedTypes.has(object.contentType) || !hasValidSignature(object.body, object.contentType)) {
      return NextResponse.json({ error: 'Stored evidence has an unsupported or invalid file type' }, { status: 415, headers: { 'Cache-Control': 'no-store' } })
    }
    const body = new Uint8Array(object.body.byteLength)
    body.set(object.body)
    return new NextResponse(body.buffer, {
      headers: {
        'Content-Type': object.contentType,
        'Content-Length': String(body.byteLength),
        'Content-Disposition': 'inline; filename="tire-evidence"',
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not retrieve tire evidence' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}
