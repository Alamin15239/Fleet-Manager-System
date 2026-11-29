import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireRolePermission } from '@/lib/permission-middleware'
import { deleteOrganizationObject, getOrganizationObject, putOrganizationObject } from '@/lib/object-storage'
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


const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024

function evidenceFileType(file: File) {
  return allowedTypes.has(file.type)
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let uploadedKey: string | undefined
  try {
    const user = await requireRolePermission(request, 'tire-management', 'update')
    const { id } = await params
    const eventRows = await db.$queryRaw<Array<{ id: string; tireId: string; evidenceUrl: string | null }>>`SELECT "id", "tireId", "evidenceUrl" FROM "tire_lifecycle_events" WHERE "id" = ${id} LIMIT 1`
    const event = eventRows[0]
    if (!event) return NextResponse.json({ error: 'Tire event not found' }, { status: 404 })

    const form = await request.formData()
    const submitted = form.get('file')
    if (!(submitted instanceof File) || submitted.size <= 0) {
      return NextResponse.json({ error: 'Choose an evidence file' }, { status: 400 })
    }
    if (submitted.size > MAX_EVIDENCE_BYTES) {
      return NextResponse.json({ error: 'Evidence files must be 10 MB or smaller' }, { status: 413 })
    }
    if (!evidenceFileType(submitted)) {
      return NextResponse.json({ error: 'Upload a PDF, JPG, PNG, GIF or WEBP file' }, { status: 415 })
    }

    const bytes = Buffer.from(await submitted.arrayBuffer())
    if (!hasValidSignature(bytes, submitted.type)) {
      return NextResponse.json({ error: 'The evidence content does not match its declared file type' }, { status: 415 })
    }
    const stored = await putOrganizationObject({
      organizationId: user.organizationId || user.organizationSlug || 'primary',
      module: 'tire-evidence',
      entityId: event.tireId,
      fileName: submitted.name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 180) || 'tire-evidence',
      contentType: submitted.type,
      body: bytes,
    })
    uploadedKey = stored.key
    if (!isTireEvidenceObjectKey(stored.key, user.organizationId || user.organizationSlug || 'primary', event.tireId)) {
      throw new Error('Generated tire evidence storage key failed validation')
    }

    const pointer = 's3://' + stored.key
    const updated = await db.$executeRaw`UPDATE "tire_lifecycle_events" SET "evidenceUrl" = ${pointer} WHERE "id" = ${id} AND "tireId" = ${event.tireId}`
    if (updated !== 1) {
      await deleteOrganizationObject(stored.key).catch(() => undefined)
      uploadedKey = undefined
      return NextResponse.json({ error: 'Tire event changed before evidence could be attached' }, { status: 409 })
    }
    uploadedKey = undefined

    const oldPointer = event.evidenceUrl || ''
    if (oldPointer.startsWith('s3://')) {
      const oldKey = oldPointer.slice(5)
      const organizationId = user.organizationId || user.organizationSlug || 'primary'
      if (isTireEvidenceObjectKey(oldKey, organizationId, event.tireId)) {
        await deleteOrganizationObject(oldKey).catch(error => console.error('Old tire evidence cleanup failed:', error))
      }
    }
    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (uploadedKey) await deleteOrganizationObject(uploadedKey).catch(cleanupError => console.error('Failed to clean up tire evidence:', cleanupError))
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not attach tire evidence' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRolePermission(request, 'tire-management', 'read')
    const { id } = await params
    const eventRows = await db.$queryRaw<Array<{ id: string; tireId: string; evidenceUrl: string | null }>>`SELECT "id", "tireId", "evidenceUrl" FROM "tire_lifecycle_events" WHERE "id" = ${id} LIMIT 1`
    const event = eventRows[0]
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

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRolePermission(request, 'tire-management', 'update')
    const { id } = await params
    const eventRows = await db.$queryRaw<Array<{ id: string; tireId: string; evidenceUrl: string | null }>>`SELECT "id", "tireId", "evidenceUrl" FROM "tire_lifecycle_events" WHERE "id" = ${id} LIMIT 1`
    const event = eventRows[0]
    if (!event) return NextResponse.json({ error: 'Tire event not found' }, { status: 404 })
    if (!event.evidenceUrl?.startsWith('s3://')) return NextResponse.json({ success: true, removed: false })

    const organizationId = user.organizationId || user.organizationSlug || 'primary'
    const key = event.evidenceUrl.slice(5)
    if (!isTireEvidenceObjectKey(key, organizationId, event.tireId)) {
      return NextResponse.json({ error: 'Tire evidence not found' }, { status: 404 })
    }

    const updated = await db.$executeRaw`UPDATE "tire_lifecycle_events" SET "evidenceUrl" = NULL WHERE "id" = ${id} AND "evidenceUrl" = ${event.evidenceUrl}`
    if (updated !== 1) return NextResponse.json({ error: 'Tire event changed before evidence could be removed' }, { status: 409 })

    // The database pointer is cleared first. A failed bucket deletion leaves an
    // orphaned object for later cleanup, never a database link to a missing file.
    await deleteOrganizationObject(key).catch(error => console.error('Tire evidence deletion failed:', error))
    return NextResponse.json({ success: true, removed: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not remove tire evidence' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}
