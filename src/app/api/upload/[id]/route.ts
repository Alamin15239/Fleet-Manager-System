import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin, requireAuth } from '@/lib/auth'
import { requireRolePermission } from '@/lib/permission-middleware'
import { deleteOrganizationObject, getOrganizationObject, isOrganizationObjectKey } from '@/lib/object-storage'
import { IMPORT_STORAGE_MODULES } from '@/lib/import-file-storage'

export const runtime = 'nodejs'

function importResource(moduleName: unknown) {
  if (typeof moduleName !== 'string') return null
  if (!Object.prototype.hasOwnProperty.call(IMPORT_STORAGE_MODULES, moduleName)) return null
  return IMPORT_STORAGE_MODULES[moduleName as keyof typeof IMPORT_STORAGE_MODULES] || null
}

function validStoredArtifactPointer(key: string, organizationId: string, storageMeta: any) {
  const moduleAccess = importResource(storageMeta?.module)
  const entityId = typeof storageMeta?.entityId === 'string' ? storageMeta.entityId : ''
  return Boolean(moduleAccess) &&
    storageMeta?.organizationId === organizationId &&
    entityId.length > 0 &&
    key.split('/').length === 5 &&
    isOrganizationObjectKey(key, organizationId) &&
    key.startsWith(`organizations/${organizationId}/${storageMeta.module}/${entityId}/`)
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireAuth(request)
    const { id } = await params
    const document = await db.document.findUnique({ where: { id }, select: { type: true, fileUrl: true, title: true, editorState: true } })
    const isStoredArtifact = document?.type === 'import' || document?.type === 'report'
    if (!document || (!isStoredArtifact && !['truck', 'maintenance', 'purchase-invoice'].includes(document.type)) || !document.fileUrl?.startsWith('s3://')) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 })
    }

    const storageMeta = (document.editorState as any)?.storage
    const resource = isStoredArtifact
      ? importResource(storageMeta?.module)
      : document.type === 'truck' ? 'trucks' : document.type === 'purchase-invoice' ? 'purchase-invoices' : 'maintenance'
    if (!resource) return NextResponse.json({ error: 'File not found' }, { status: 404 })
    if (resource === 'admin') await requireAdmin(request)
    else await requireRolePermission(request, resource, 'read')

    const key = document.fileUrl.slice(5)
    const expectedOrganizationId = user.organizationId || user.organizationSlug || 'primary'
    const validPointer = isStoredArtifact
      ? validStoredArtifactPointer(key, expectedOrganizationId, storageMeta)
      : isOrganizationObjectKey(key, expectedOrganizationId) &&
        storageMeta?.organizationId === expectedOrganizationId &&
        storageMeta?.entityId != null &&
        storageMeta?.module === (document.type === 'truck' ? 'truck-documents' : document.type === 'purchase-invoice' ? 'purchase-invoice-documents' : 'maintenance-documents')
    if (!validPointer) return NextResponse.json({ error: 'File not found' }, { status: 404 })

    const parentExists = isStoredArtifact
      ? true
      : document.type === 'purchase-invoice'
        ? Boolean(await db.purchaseInvoice.findUnique({ where: { id: String(storageMeta.entityId) }, select: { id: true } }))
        : document.type === 'truck'
          ? Boolean(await db.truck.findFirst({ where: { id: String(storageMeta.entityId), isDeleted: false }, select: { id: true } }))
          : Boolean(
            (await db.maintenanceRecord.findFirst({ where: { id: String(storageMeta.entityId), isDeleted: false }, select: { id: true } })) ||
            (await db.trailerMaintenanceRecord.findFirst({ where: { id: String(storageMeta.entityId), isDeleted: false }, select: { id: true } })) ||
            (await db.workshopJobCard.findFirst({ where: { id: String(storageMeta.entityId) }, select: { id: true } }))
          )
    if (!parentExists) return NextResponse.json({ error: 'File not found' }, { status: 404 })

    const object = await getOrganizationObject(key)
    const safeName = (storageMeta?.fileName || document.title || 'download').replace(/[\r\n"\\]/g, '_')
    const disposition = isStoredArtifact && request.nextUrl.searchParams.get('inline') !== '1' ? 'attachment' : 'inline'
    return new NextResponse(object.body, { headers: {
      'Content-Type': object.contentType,
      'Content-Length': String(object.contentLength),
      'Content-Disposition': disposition + '; filename="' + safeName + '"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not retrieve file' : 'Access denied' }, { status })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireAuth(request)
    const { id } = await params
    const document = await db.document.findUnique({ where: { id }, select: { type: true, fileUrl: true, editorState: true } })
    const isStoredArtifact = document?.type === 'import' || document?.type === 'report'
    if (!document || (!isStoredArtifact && !['truck', 'maintenance', 'purchase-invoice'].includes(document.type)) || !document.fileUrl?.startsWith('s3://')) {
      return NextResponse.json({ error: 'File not found or is not stored in object storage' }, { status: 404 })
    }

    const storageMeta = (document.editorState as any)?.storage
    const resource = isStoredArtifact
      ? importResource(storageMeta?.module)
      : document.type === 'truck' ? 'trucks' : document.type === 'purchase-invoice' ? 'purchase-invoices' : 'maintenance'
    if (!resource) return NextResponse.json({ error: 'File not found' }, { status: 404 })
    if (resource === 'admin') await requireAdmin(request)
    else await requireRolePermission(request, resource, 'delete')

    const key = document.fileUrl.slice(5)
    const expectedOrganizationId = user.organizationId || user.organizationSlug || 'primary'
    const validPointer = isStoredArtifact
      ? validStoredArtifactPointer(key, expectedOrganizationId, storageMeta)
      : isOrganizationObjectKey(key, expectedOrganizationId) &&
        storageMeta?.organizationId === expectedOrganizationId &&
        storageMeta?.entityId != null &&
        storageMeta?.module === (document.type === 'truck' ? 'truck-documents' : document.type === 'purchase-invoice' ? 'purchase-invoice-documents' : 'maintenance-documents')
    if (!validPointer) return NextResponse.json({ error: 'File not found' }, { status: 404 })

    const parentExists = isStoredArtifact
      ? true
      : document.type === 'purchase-invoice'
        ? Boolean(await db.purchaseInvoice.findUnique({ where: { id: String(storageMeta.entityId) }, select: { id: true } }))
        : document.type === 'truck'
          ? Boolean(await db.truck.findFirst({ where: { id: String(storageMeta.entityId), isDeleted: false }, select: { id: true } }))
          : Boolean(
            (await db.maintenanceRecord.findFirst({ where: { id: String(storageMeta.entityId), isDeleted: false }, select: { id: true } })) ||
            (await db.trailerMaintenanceRecord.findFirst({ where: { id: String(storageMeta.entityId), isDeleted: false }, select: { id: true } })) ||
            (await db.workshopJobCard.findFirst({ where: { id: String(storageMeta.entityId) }, select: { id: true } }))
          )
    if (!parentExists) return NextResponse.json({ error: 'File not found' }, { status: 404 })

    await db.document.delete({ where: { id } })
    await deleteOrganizationObject(key).catch(error => console.error('Stored upload cleanup failed:', error))
    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token', 'User not found or inactive'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: status === 500 ? 'Could not delete file' : 'Access denied' }, { status })
  }
}
