import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin, requireAuth } from '@/lib/auth'
import { requireRolePermission } from '@/lib/permission-middleware'
import { db } from '@/lib/db'
import { isOrganizationObjectKey } from '@/lib/object-storage'
import { archiveImportFile, IMPORT_STORAGE_MODULES } from '@/lib/import-file-storage'

export const runtime = 'nodejs'

const MAX_REPORT_BYTES = 25 * 1024 * 1024
const allowedTypes = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'text/plain',
])

function hasValidSignature(bytes: Buffer, contentType: string) {
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-'
  if (contentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  }
  if (contentType === 'application/vnd.ms-excel') {
    return bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
  }
  if (contentType === 'text/csv' || contentType === 'text/plain') {
    return bytes.length > 0 && !bytes.includes(0)
  }
  return false
}


export async function GET(request: NextRequest) {
  try {
    const administrator = await requireAdmin(request)
    if (!administrator.isPrimaryOrganization) return NextResponse.json({ error: 'Primary organization administrator access required' }, { status: 403 })
    const organizationId = administrator.organizationId || administrator.organizationSlug || 'primary'
    const documents = await db.document.findMany({
      where: { type: { in: ['import', 'report'] } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { id: true, title: true, type: true, fileUrl: true, editorState: true, createdAt: true },
    })
    const artifacts = documents
      .filter(document => (document.editorState as any)?.storage?.organizationId === organizationId)
      .map(document => {
        const metadata = (document.editorState as any)?.storage
        const key = document.fileUrl?.startsWith('s3://') ? document.fileUrl.slice(5) : ''
        const storageModule = typeof metadata?.module === 'string' ? metadata.module : ''
        const entityId = typeof metadata?.entityId === 'string' ? metadata.entityId : ''
        const allowed = Object.prototype.hasOwnProperty.call(IMPORT_STORAGE_MODULES, storageModule)
        const validPointer = Boolean(
          allowed && entityId && key.split('/').length === 5 &&
          isOrganizationObjectKey(key, organizationId) &&
          key.startsWith(`organizations/${organizationId}/${storageModule}/${entityId}/`)
        )
        return {
          id: document.id,
          title: metadata?.fileName || document.title,
          type: document.type,
          module: storageModule,
          category: metadata?.category || '',
          size: Number(metadata?.size || 0),
          createdAt: document.createdAt,
          validPointer,
          url: validPointer ? '/api/upload/' + document.id : null,
          inlineUrl: validPointer ? '/api/upload/' + document.id + '?inline=1' : null,
        }
      })
    return NextResponse.json({ artifacts }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401
      : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not list stored artifacts' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireAuth(request)
    const form = await request.formData()
    const storageModule = String(form.get('module') || '') as keyof typeof IMPORT_STORAGE_MODULES
    const resource = Object.prototype.hasOwnProperty.call(IMPORT_STORAGE_MODULES, storageModule) ? IMPORT_STORAGE_MODULES[storageModule] : null
    if (!resource) return NextResponse.json({ error: 'Unsupported report storage category' }, { status: 400 })

    const user = resource === 'admin' ? await requireAdmin(request) : await requireRolePermission(request, resource, 'read')
    const submitted = form.get('file')
    if (!(submitted instanceof File) || submitted.size <= 0) {
      return NextResponse.json({ error: 'Choose a generated report file' }, { status: 400 })
    }
    if (submitted.size > MAX_REPORT_BYTES) {
      return NextResponse.json({ error: 'Generated reports must be 25 MB or smaller' }, { status: 413 })
    }
    const contentType = submitted.type.split(';', 1)[0].trim().toLowerCase()
    if (!allowedTypes.has(contentType)) {
      return NextResponse.json({ error: 'Unsupported report format' }, { status: 415 })
    }

    const body = Buffer.from(await submitted.arrayBuffer())
    if (!hasValidSignature(body, contentType)) {
      return NextResponse.json({ error: 'Report content does not match its declared file type' }, { status: 415 })
    }

    const archived = await archiveImportFile({
      organizationId: user.organizationId || user.organizationSlug || 'primary',
      userId: user.id,
      module: storageModule,
      fileName: submitted.name,
      contentType,
      body,
      documentType: 'report',
      category: 'generated-report',
    })
    return NextResponse.json({ success: true, ...archived }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401
      : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not archive generated report' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}
