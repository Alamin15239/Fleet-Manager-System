import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { requireRolePermission } from '@/lib/permission-middleware'
import { getOrganizationObject, isOrganizationObjectKey } from '@/lib/object-storage'
import { vehicleDocumentOwnerExists } from '@/lib/vehicle-document-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const allowedMimeTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])

function safeFileName(value: string | null | undefined) {
  return (value || 'vehicle-document').replace(/[\\r\\n"\\\\/]/g, '_').slice(0, 180)
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authenticatedUser = await requireAuth(request)
    const { id } = await params
    const document = await db.vehicleDocument.findUnique({
      where: { id },
      select: {
        id: true,
        truckId: true,
        trailerId: true,
        driverId: true,
        vehicleId: true,
        fileName: true,
        mimeType: true,
        fileData: true,
      },
    })

    if (!document || !document.fileData) {
      return NextResponse.json({ error: 'Vehicle document not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }

    // Check the live parent record inside the caller's tenant before returning bytes.
    if (!await vehicleDocumentOwnerExists(db, document)) {
      return NextResponse.json({ error: 'Vehicle document not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }

    // Match the existing vehicle-document register permissions.
    const resource = document.trailerId ? 'trailers' : 'trucks'
    const user = await requireRolePermission(request, resource, 'read')
    if (user.id !== authenticatedUser.id) throw new Error('Invalid authenticated user context')
    const pointer = Buffer.from(document.fileData).toString('utf8')
    let bytes: Buffer
    let contentType = document.mimeType && allowedMimeTypes.has(document.mimeType)
      ? document.mimeType
      : 'application/octet-stream'

    if (pointer.startsWith('s3://')) {
      const key = pointer.slice(5)
      const organizationId = user.organizationId || user.organizationSlug || 'primary'
      if (!isOrganizationObjectKey(key, organizationId)) {
        return NextResponse.json({ error: 'Vehicle document not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }
      const object = await getOrganizationObject(key)
      bytes = object.body
      contentType = allowedMimeTypes.has(object.contentType) ? object.contentType : 'application/octet-stream'
    } else {
      bytes = Buffer.from(document.fileData)
    }

    // Copy into a fresh ArrayBuffer so the Web Response BodyInit type is unambiguous.
    const responseBody = new Uint8Array(bytes.byteLength)
    responseBody.set(bytes)

    return new NextResponse(responseBody.buffer, {
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': 'inline; filename="' + safeFileName(document.fileName) + '"',
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const unauthorized = ['No token provided', 'Invalid token'].includes(message)
    const forbidden = message === 'Insufficient permissions'
    return NextResponse.json(
      { error: unauthorized ? 'Authentication required' : forbidden ? 'Access denied' : 'Could not retrieve vehicle document' },
      { status: unauthorized ? 401 : forbidden ? 403 : 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
