import { NextRequest, NextResponse } from 'next/server'
import { db, findOrganizationBySlug, withOrganization } from '@/lib/db'
import { getOrganizationObject, isOrganizationObjectKey } from '@/lib/object-storage'


const allowedDocumentTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])

function hasValidDocumentSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-'
  if (contentType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (contentType === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  return false
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return NextResponse.json({ error: 'Invalid document link.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }

  const organizationSlug = request.nextUrl.searchParams.get('org')
  if (!organizationSlug) {
    return NextResponse.json({ error: 'This document link is incomplete.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }

  try {
    // Resolve the tenant from the public link, then perform the token lookup
    // only against that tenant's database. Never fall back to the primary DB.
    const organization = await findOrganizationBySlug(organizationSlug)
    return await withOrganization(organization, async () => {
      const document = await db.vehicleDocument.findUnique({
        where: { shareToken: token },
        select: { fileName: true, mimeType: true, fileData: true, shareExpiresAt: true },
      })

      if (!document || !document.fileData || !document.shareExpiresAt || document.shareExpiresAt <= new Date()) {
        return new NextResponse('This document link has expired or is no longer available.', {
          status: 410,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        })
      }

      const pointer = Buffer.from(document.fileData).toString('utf8')
      const objectKey = pointer.startsWith('s3://') ? pointer.slice(5) : null
      if (objectKey && !isOrganizationObjectKey(objectKey, organization.id)) {
        return new NextResponse('This document link is no longer available.', { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }
      const object = objectKey ? await getOrganizationObject(objectKey) : null
      const mimeType = object?.contentType || (document.mimeType && allowedDocumentTypes.has(document.mimeType) ? document.mimeType : '')
      const bytes = object ? object.body : Buffer.from(document.fileData)
      if (!allowedDocumentTypes.has(mimeType) || !hasValidDocumentSignature(bytes, mimeType)) {
        return new NextResponse('This document file is invalid or unsupported.', { status: 415, headers: { 'Cache-Control': 'no-store' } })
      }
      return new NextResponse(bytes, { headers: {
        'Content-Type': mimeType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': 'inline; filename="' + (document.fileName || 'document').replace(/[\r\n"\\]/g, '_') + '"',
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      } })
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const notFound = message === 'Organization was not found or is not ready'
    return NextResponse.json(
      { error: notFound ? 'This document link is no longer available.' : 'Could not retrieve this document.' },
      { status: notFound ? 404 : 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
