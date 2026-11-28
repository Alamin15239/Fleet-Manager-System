import { NextRequest, NextResponse } from 'next/server'
import { db, findOrganizationBySlug, withOrganization } from '@/lib/db'
import { verifyJobCardShareToken } from '@/lib/job-card-share'
import { collectJobCardStorageKeys, isJobCardShareObjectKey } from '@/lib/job-card-share-storage'
import { getOrganizationObject } from '@/lib/object-storage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const allowedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp'])

function hasValidSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-'
  if (contentType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (contentType === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))
  if (contentType === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.toString('ascii', 0, 4) === 'RIFF'
  return false
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const token = request.nextUrl.searchParams.get('token') || ''
  const organizationSlug = request.nextUrl.searchParams.get('org') || ''
  const key = request.nextUrl.searchParams.get('key') || ''

  if (!organizationSlug || !verifyJobCardShareToken(id, organizationSlug, token)) {
    return NextResponse.json({ error: 'This job-card link is invalid' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }

  try {
    const organization = await findOrganizationBySlug(organizationSlug)
    return await withOrganization(organization, async () => {
      if (!isJobCardShareObjectKey(key, organization.id || organization.slug, id)) {
        return NextResponse.json({ error: 'File not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }

      const jobCard = await db.workshopJobCard.findUnique({
        where: { id },
        select: { items: true, checklist: true, technicianSignature: true, supervisorSignature: true, driverSignature: true },
      })
      if (!jobCard || !collectJobCardStorageKeys(jobCard).has(key)) {
        return NextResponse.json({ error: 'File not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
      }

      const object = await getOrganizationObject(key)
      if (!allowedTypes.has(object.contentType) || !hasValidSignature(object.body, object.contentType)) {
        return NextResponse.json({ error: 'Stored file has an unsupported or invalid type' }, { status: 415, headers: { 'Cache-Control': 'no-store' } })
      }
      const body = new Uint8Array(object.body.byteLength)
      body.set(object.body)
      return new NextResponse(body.buffer, {
        headers: {
          'Content-Type': object.contentType,
          'Content-Length': String(body.byteLength),
          'Content-Disposition': 'inline; filename="job-card-file"',
          'Cache-Control': 'private, no-store, max-age=0',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      })
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'Organization was not found or is not ready') {
      return NextResponse.json({ error: 'Job-card link not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    return NextResponse.json({ error: 'Unable to retrieve shared job-card file' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
