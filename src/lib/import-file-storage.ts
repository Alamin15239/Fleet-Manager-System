import { randomUUID } from 'node:crypto'
import { db } from '@/lib/db'
import { deleteOrganizationObject, putOrganizationObject } from '@/lib/object-storage'

export const IMPORT_STORAGE_MODULES = {
  'job-card-imports': 'maintenance',
  'tire-usage-imports': 'tire-management',
  'tire-stock-receipts': 'tire-management',
  'oil-change-imports': 'maintenance',
} as const

export async function archiveImportFile(input: {
  organizationId: string
  userId: string
  module: keyof typeof IMPORT_STORAGE_MODULES
  fileName: string
  contentType?: string
  body: Buffer
}) {
  if (!IMPORT_STORAGE_MODULES[input.module]) throw new Error('Unsupported import archive module')
  if (!input.body.length) throw new Error('Import file is empty')

  const entityId = randomUUID()
  const fileName = input.fileName
    .replace(/[\u0000-\u001f\u007f\r\n"\\/]/g, '_')
    .trim()
    .slice(0, 180) || 'import-file'
  const contentType = input.contentType || 'application/octet-stream'
  const stored = await putOrganizationObject({
    organizationId: input.organizationId,
    module: input.module,
    entityId,
    fileName,
    contentType,
    body: input.body,
  })

  try {
    const document = await db.document.create({
      data: {
        title: fileName,
        type: 'import',
        fileUrl: 's3://' + stored.key,
        createdById: input.userId,
        editorState: {
          storage: {
            organizationId: input.organizationId,
            module: input.module,
            entityId,
            fileName,
            contentType,
            size: input.body.byteLength,
            category: 'source-import',
          },
        },
      },
      select: { id: true },
    })
    return { id: document.id, url: '/api/upload/' + document.id, fileName, size: input.body.byteLength }
  } catch (error) {
    await deleteOrganizationObject(stored.key).catch(cleanupError => {
      console.error('Failed to clean up untracked import source file:', cleanupError)
    })
    throw error
  }
}
