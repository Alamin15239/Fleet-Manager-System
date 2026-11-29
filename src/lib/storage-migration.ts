import { createHash } from 'node:crypto'
import { deleteOrganizationObject, getOrganizationObject, listOrganizationObjectKeys, putOrganizationObject } from '@/lib/object-storage'
import { extractS3ObjectKeys, isSafeOrganizationObjectKey } from '@/lib/storage-pointer-parser'

const MAX_FILE_BYTES = 25 * 1024 * 1024
const DATA_URI = /^data:(image\/(?:jpeg|png|gif|webp)|application\/(?:pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document|vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet));base64,([A-Za-z0-9+/]+={0,2})$/i

export type StorageMigrationResult = {
  scanned: number
  planned: number
  migrated: number
  skipped: number
  failed: number
  failures: Array<{ type: string; id: string; reason: string }>
  remaining: Record<string, number>
}

function parseDataUri(value: unknown) {
  if (typeof value !== 'string') return null
  const match = value.match(DATA_URI)
  if (!match) return null
  const body = Buffer.from(match[2], 'base64')
  if (!body.length || body.byteLength > MAX_FILE_BYTES) throw new Error('Embedded file is empty or exceeds the 25 MB migration limit')
  const starts = (bytes: number[]) => body.length >= bytes.length && body.subarray(0, bytes.length).equals(Buffer.from(bytes))
  const valid = match[1].toLowerCase() === 'image/jpeg' ? starts([0xff, 0xd8, 0xff])
    : match[1].toLowerCase() === 'image/png' ? starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      : match[1].toLowerCase() === 'image/gif' ? ['GIF87a', 'GIF89a'].includes(body.subarray(0, 6).toString('ascii'))
        : match[1].toLowerCase() === 'image/webp' ? body.length >= 12 && body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 12) === 'WEBP'
          : match[1].toLowerCase() === 'application/pdf' ? body.subarray(0, 5).toString('ascii') === '%PDF-'
            : match[1].toLowerCase().startsWith('application/vnd.openxmlformats') ? starts([0x50, 0x4b, 0x03, 0x04])
              : starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  if (!valid) throw new Error('Embedded file content does not match its declared type')
  return { contentType: match[1].toLowerCase(), body }
}

function extensionFor(contentType: string, fallback = 'bin') {
  const extensions: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
    'application/pdf': 'pdf', 'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  }
  return extensions[contentType] || fallback.split('.').pop()?.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin'
}

function hasValidVehicleDocumentSignature(body: Buffer, contentType: string) {
  if (contentType === 'application/pdf') return body.subarray(0, 5).toString('ascii') === '%PDF-'
  if (contentType === 'image/jpeg') return body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff
  if (contentType === 'image/png') return body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (contentType === 'image/webp') return body.length >= 12 && body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 12) === 'WEBP'
  return false
}

async function storeAndVerify(input: { organizationId: string; module: string; entityId: string; fileName: string; contentType: string; body: Buffer }) {
  const stored = await putOrganizationObject(input)
  try {
    const copy = await getOrganizationObject(stored.key)
    const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
    if (hash(copy.body) !== hash(input.body)) throw new Error('Bucket verification failed')
    return stored.key
  } catch (error) {
    await deleteOrganizationObject(stored.key).catch(() => undefined)
    throw error
  }
}

async function migrateJson(client: any, table: string, column: string, id: string, value: unknown, organizationId: string, module: string, execute: boolean, result: StorageMigrationResult) {
  const uploadedKeys: string[] = []
  const visit = async (current: unknown, path: string): Promise<unknown> => {
    const parsed = parseDataUri(current)
    if (parsed) {
      result.scanned++
      if (!execute) { result.planned++; return current }
      const key = await storeAndVerify({ organizationId, module, entityId: id, fileName: `${path.replace(/[^a-z0-9_-]/gi, '_') || 'attachment'}.${extensionFor(parsed.contentType)}`, contentType: parsed.contentType, body: parsed.body })
      uploadedKeys.push(key)
      return `s3://${key}`
    }
    if (Array.isArray(current)) return Promise.all(current.map((item, index) => visit(item, `${path}.${index}`)))
    if (current && typeof current === 'object') {
      const output: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) output[key] = await visit(child, path ? `${path}.${key}` : key)
      return output
    }
    return current
  }

  try {
    const migrated = await visit(value, '')
    if (!execute || JSON.stringify(migrated) === JSON.stringify(value)) return
    let updated = 0
    if (table === 'workshop_job_cards' && column === 'items') updated = await client.$executeRaw`UPDATE "workshop_job_cards" SET "items" = ${JSON.stringify(migrated)}::jsonb, "updatedAt" = NOW() WHERE "id" = ${id} AND "items" IS NOT DISTINCT FROM ${JSON.stringify(value)}::jsonb`
    else if (table === 'workshop_job_cards' && column === 'checklist') updated = await client.$executeRaw`UPDATE "workshop_job_cards" SET "checklist" = ${JSON.stringify(migrated)}::jsonb, "updatedAt" = NOW() WHERE "id" = ${id} AND "checklist" IS NOT DISTINCT FROM ${JSON.stringify(value)}::jsonb`
    else if (table === 'maintenance_records' && column === 'attachments') updated = await client.$executeRaw`UPDATE "maintenance_records" SET "attachments" = ${JSON.stringify(migrated)}::jsonb, "updatedAt" = NOW() WHERE "id" = ${id} AND "attachments" IS NOT DISTINCT FROM ${JSON.stringify(value)}::jsonb`
    else if (table === 'trailer_maintenance_records' && column === 'attachments') updated = await client.$executeRaw`UPDATE "trailer_maintenance_records" SET "attachments" = ${JSON.stringify(migrated)}::jsonb, "updatedAt" = NOW() WHERE "id" = ${id} AND "attachments" IS NOT DISTINCT FROM ${JSON.stringify(value)}::jsonb`
    if (updated !== 1) throw new Error('Database record changed during migration; original value was preserved')
    result.migrated += uploadedKeys.length
  } catch (error) {
    await Promise.all(uploadedKeys.map(key => deleteOrganizationObject(key).catch(() => undefined)))
    throw error
  }
}

export async function migrateOrganizationStorage(client: any, organizationId: string, execute: boolean): Promise<StorageMigrationResult> {
  const result: StorageMigrationResult = { scanned: 0, planned: 0, migrated: 0, skipped: 0, failed: 0, failures: [], remaining: {} }
  const fail = (type: string, id: string, error: unknown) => { result.failed++; result.failures.push({ type, id, reason: error instanceof Error ? error.message.slice(0, 200) : 'Migration failed' }) }

  const profiles = await client.$queryRaw`SELECT "id", "profileImage" FROM "users" WHERE "profileImage" LIKE ${'data:image%'}` as Array<{ id: string; profileImage: string | null }>
  for (const row of profiles) {
    try {
      const parsed = parseDataUri(row.profileImage)
      if (!parsed) { result.skipped++; continue }
      result.scanned++
      if (!execute) { result.planned++; continue }
      const key = await storeAndVerify({ organizationId, module: 'profile-images', entityId: row.id, fileName: `profile.${extensionFor(parsed.contentType, 'jpg')}`, contentType: parsed.contentType, body: parsed.body })
      const updated = await client.$executeRaw`UPDATE "users" SET "profileImage" = ${`s3://${key}`} WHERE "id" = ${row.id} AND "profileImage" = ${row.profileImage}`
      if (!updated) await deleteOrganizationObject(key).catch(() => undefined); else result.migrated++
    } catch (error) { fail('profileImage', row.id, error) }
  }

  const trucks = await client.$queryRaw`SELECT "id", "image" FROM "trucks" WHERE "image" LIKE ${'data:image%'} AND "isDeleted" = FALSE` as Array<{ id: string; image: string | null }>
  for (const row of trucks) {
    try {
      const parsed = parseDataUri(row.image)
      if (!parsed) { result.skipped++; continue }
      result.scanned++
      if (!execute) { result.planned++; continue }
      const key = await storeAndVerify({ organizationId, module: 'truck-images', entityId: row.id, fileName: `truck.${extensionFor(parsed.contentType, 'jpg')}`, contentType: parsed.contentType, body: parsed.body })
      const updated = await client.$executeRaw`UPDATE "trucks" SET "image" = ${`s3://${key}`} WHERE "id" = ${row.id} AND "image" = ${row.image}`
      if (!updated) await deleteOrganizationObject(key).catch(() => undefined); else result.migrated++
    } catch (error) { fail('truck.image', row.id, error) }
  }

  const vehicleDocuments = await client.$queryRaw`SELECT "id", "fileName", "mimeType", "fileData" FROM "vehicle_documents" WHERE "fileData" IS NOT NULL ORDER BY "id"` as Array<{ id: string; fileName: string | null; mimeType: string | null; fileData: Uint8Array }>
  for (const row of vehicleDocuments) {
    const oldBytes = Buffer.from(row.fileData || [])
    if (!oldBytes.length || oldBytes.toString('utf8').startsWith('s3://')) { result.skipped++; continue }
    result.scanned++
    try {
      if (oldBytes.byteLength > MAX_FILE_BYTES) throw new Error('Vehicle document exceeds the 25 MB migration limit')
      if (!row.mimeType || !hasValidVehicleDocumentSignature(oldBytes, row.mimeType)) {
        throw new Error('Vehicle document has an unsupported MIME type or invalid file signature; original bytes were preserved')
      }
      if (!execute) { result.planned++; continue }
      const key = await storeAndVerify({ organizationId, module: 'vehicle-documents', entityId: row.id, fileName: row.fileName || `vehicle-document.${extensionFor(row.mimeType)}`, contentType: row.mimeType, body: oldBytes })
      const updated = await client.$executeRaw`UPDATE "vehicle_documents" SET "fileData" = ${Buffer.from(`s3://${key}`)} WHERE "id" = ${row.id} AND "fileData" = ${oldBytes}`
      if (!updated) await deleteOrganizationObject(key).catch(() => undefined); else result.migrated++
    } catch (error) { fail('vehicleDocument.fileData', row.id, error) }
  }

  const documents = await client.$queryRaw`SELECT "id", "title", "type", "fileUrl", "editorState" FROM "documents" WHERE "fileUrl" LIKE ${'data:%'}` as Array<{ id: string; title: string; type: string; fileUrl: string | null; editorState: unknown }>
  for (const row of documents) {
    try {
      const parsed = parseDataUri(row.fileUrl)
      const metadata = row.editorState && typeof row.editorState === 'object' ? row.editorState as Record<string, any> : {}
      const storage = metadata.storage && typeof metadata.storage === 'object' ? metadata.storage : {}
      const entityId = typeof storage.entityId === 'string' ? storage.entityId : row.id
      if (!parsed) { result.skipped++; continue }
      result.scanned++
      if (!execute) { result.planned++; continue }
      const storageModule = row.type === 'truck' ? 'truck-documents' : row.type === 'purchase-invoice' ? 'purchase-invoice-documents' : 'maintenance-documents'
      const fileName = row.title || `document.${extensionFor(parsed.contentType)}`
      const key = await storeAndVerify({ organizationId, module: storageModule, entityId, fileName, contentType: parsed.contentType, body: parsed.body })
      const updated = await client.$executeRaw`UPDATE "documents" SET "fileUrl" = ${`s3://${key}`}, "editorState" = ${JSON.stringify({ ...metadata, storage: { organizationId, module: storageModule, entityId, fileName, contentType: parsed.contentType, size: parsed.body.byteLength } })}::jsonb, "updatedAt" = NOW() WHERE "id" = ${row.id} AND "fileUrl" = ${row.fileUrl}`
      if (!updated) await deleteOrganizationObject(key).catch(() => undefined); else result.migrated++
    } catch (error) { fail('document.fileUrl', row.id, error) }
  }

  const jsonSources = [
    ['workshop_job_cards', 'items', 'job-card-attachments'], ['workshop_job_cards', 'checklist', 'job-card-attachments'],
    ['maintenance_records', 'attachments', 'maintenance-attachments'], ['trailer_maintenance_records', 'attachments', 'trailer-maintenance-attachments'],
  ] as const
  for (const [table, column, module] of jsonSources) {
    try {
      const rows = table === 'workshop_job_cards' && column === 'items'
        ? await client.$queryRaw`SELECT "id", "items" AS "value" FROM "workshop_job_cards" WHERE "items"::text LIKE ${'%data:%'}` as Array<{ id: string; value: unknown }>
        : table === 'workshop_job_cards' && column === 'checklist'
          ? await client.$queryRaw`SELECT "id", "checklist" AS "value" FROM "workshop_job_cards" WHERE "checklist"::text LIKE ${'%data:%'}` as Array<{ id: string; value: unknown }>
          : table === 'maintenance_records'
            ? await client.$queryRaw`SELECT "id", "attachments" AS "value" FROM "maintenance_records" WHERE "attachments"::text LIKE ${'%data:%'}` as Array<{ id: string; value: unknown }>
            : await client.$queryRaw`SELECT "id", "attachments" AS "value" FROM "trailer_maintenance_records" WHERE "attachments"::text LIKE ${'%data:%'}` as Array<{ id: string; value: unknown }>
      for (const row of rows) await migrateJson(client, table, column, row.id, row.value, organizationId, module, execute, result)
    } catch (error) { fail(`${table}.${column}`, '*', error) }
  }

  const signatureRows = await client.$queryRaw`SELECT "id", 'technicianSignature' AS field, "technicianSignature" AS value FROM "workshop_job_cards" WHERE "technicianSignature" LIKE ${'data:%'} UNION ALL SELECT "id", 'supervisorSignature', "supervisorSignature" FROM "workshop_job_cards" WHERE "supervisorSignature" LIKE ${'data:%'} UNION ALL SELECT "id", 'driverSignature', "driverSignature" FROM "workshop_job_cards" WHERE "driverSignature" LIKE ${'data:%'}` as Array<{ id: string; field: string; value: string }>
  for (const row of signatureRows) {
    let uploadedKey: string | undefined
    try {
      const parsed = parseDataUri(row.value)
      if (!parsed) { result.skipped++; continue }
      result.scanned++
      if (!execute) { result.planned++; continue }
      uploadedKey = await storeAndVerify({ organizationId, module: 'job-card-signatures', entityId: row.id, fileName: `${row.field}.${extensionFor(parsed.contentType)}`, contentType: parsed.contentType, body: parsed.body })
      let updated = 0
      if (row.field === 'technicianSignature') updated = await client.$executeRaw`UPDATE "workshop_job_cards" SET "technicianSignature" = ${`s3://${uploadedKey}`} WHERE "id" = ${row.id} AND "technicianSignature" = ${row.value}`
      else if (row.field === 'supervisorSignature') updated = await client.$executeRaw`UPDATE "workshop_job_cards" SET "supervisorSignature" = ${`s3://${uploadedKey}`} WHERE "id" = ${row.id} AND "supervisorSignature" = ${row.value}`
      else if (row.field === 'driverSignature') updated = await client.$executeRaw`UPDATE "workshop_job_cards" SET "driverSignature" = ${`s3://${uploadedKey}`} WHERE "id" = ${row.id} AND "driverSignature" = ${row.value}`
      if (updated !== 1) throw new Error('Database record changed during signature migration; original value was preserved')
      result.migrated++
      uploadedKey = undefined
    } catch (error) {
      if (uploadedKey) await deleteOrganizationObject(uploadedKey).catch(() => undefined)
      fail(`workshopJobCard.${row.field}`, row.id, error)
    }
  }

  try {
    const tireEvidence = await client.$queryRaw`SELECT "id", "tireId", "evidenceUrl" FROM "tire_lifecycle_events" WHERE "evidenceUrl" LIKE ${'data:%'}` as Array<{ id: string; tireId: string; evidenceUrl: string }>
    for (const row of tireEvidence) {
      try {
        const parsed = parseDataUri(row.evidenceUrl)
        if (!parsed) { result.skipped++; continue }
        result.scanned++
        if (!execute) { result.planned++; continue }
        const key = await storeAndVerify({ organizationId, module: 'tire-evidence', entityId: row.tireId, fileName: `evidence-${row.id}.${extensionFor(parsed.contentType)}`, contentType: parsed.contentType, body: parsed.body })
        const updated = await client.$executeRaw`UPDATE "tire_lifecycle_events" SET "evidenceUrl" = ${`s3://${key}`} WHERE "id" = ${row.id} AND "evidenceUrl" = ${row.evidenceUrl}`
        if (!updated) await deleteOrganizationObject(key).catch(() => undefined); else result.migrated++
      } catch (error) { fail('tireLifecycleEvent.evidenceUrl', row.id, error) }
    }
  } catch (error) {
    if (!(error instanceof Error && /does not exist|relation .* not found/i.test(error.message))) fail('tireLifecycleEvent.evidenceUrl', '*', error)
  }

  const countRemaining = async (query: Promise<unknown>) => {
    const rows = await query as Array<{ count: bigint | number | string }>
    return Number(rows[0]?.count || 0)
  }
  const optionalCount = async (query: Promise<unknown>) => {
    try { return await countRemaining(query) }
    catch (error) {
      if (error instanceof Error && /does not exist|relation .* not found/i.test(error.message)) return 0
      throw error
    }
  }
  result.remaining = {
    profileImages: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "users" WHERE "profileImage" LIKE ${'data:image%'}`),
    truckImages: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "trucks" WHERE "image" LIKE ${'data:image%'}`),
    vehicleDocuments: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "vehicle_documents" WHERE "fileData" IS NOT NULL AND octet_length("fileData") > 0 AND left(encode("fileData", 'escape'), 5) <> 's3://'`),
    documentFiles: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "documents" WHERE "fileUrl" LIKE ${'data:%'}`),
    jobCardItems: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "workshop_job_cards" WHERE "items"::text LIKE ${'%data:%'}`),
    jobCardChecklist: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "workshop_job_cards" WHERE "checklist"::text LIKE ${'%data:%'}`),
    jobCardSignatures: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "workshop_job_cards" WHERE "technicianSignature" LIKE ${'data:%'} OR "supervisorSignature" LIKE ${'data:%'} OR "driverSignature" LIKE ${'data:%'}`),
    maintenanceAttachments: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "maintenance_records" WHERE "attachments"::text LIKE ${'%data:%'}`),
    trailerMaintenanceAttachments: await countRemaining(client.$queryRaw`SELECT COUNT(*) AS count FROM "trailer_maintenance_records" WHERE "attachments"::text LIKE ${'%data:%'}`),
    tireEvidence: await optionalCount(client.$queryRaw`SELECT COUNT(*) AS count FROM "tire_lifecycle_events" WHERE "evidenceUrl" LIKE ${'data:%'}`),
  }
  return result
}


export type StorageVerificationResult = {
  scanned: number
  verified: number
  missing: number
  failures: Array<{ source: string; id: string; key: string; reason: string }>
  sources: Record<string, number>
  listedObjects?: number
  orphaned?: number
  orphanKeys?: string[]
  listingError?: string
}

/**
 * Read-only verification for pointers already stored in database rows.
 * Every object is fetched from the configured S3-compatible bucket; no rows
 * or objects are changed. Cross-organization keys are rejected.
 */
export async function verifyOrganizationStorage(client: any, organizationId: string): Promise<StorageVerificationResult> {
  const result: StorageVerificationResult = { scanned: 0, verified: 0, missing: 0, failures: [], sources: {} }
  const references: Array<{ source: string; id: string; key: string; hasScheme: boolean }> = []
  const add = (source: string, id: string, value: unknown) => {
    const text = ArrayBuffer.isView(value) ? Buffer.from(value as Uint8Array).toString('utf8') : typeof value === 'string' ? value : (JSON.stringify(value ?? '') || '')
    for (const key of extractS3ObjectKeys(value)) {
      const hasScheme = text.toLowerCase().includes('s3://' + key.toLowerCase())
      references.push({ source, id, key, hasScheme })
      result.sources[source] = (result.sources[source] || 0) + 1
    }
  }

  const vehicleDocuments = await client.$queryRaw`SELECT "id", "fileData" FROM "vehicle_documents" WHERE "fileData" IS NOT NULL` as Array<{id:string;fileData:Uint8Array}>
  for (const row of vehicleDocuments) add('vehicle_documents.fileData', row.id, row.fileData)

  const documents = await client.$queryRaw`SELECT "id", "fileUrl" FROM "documents" WHERE "fileUrl" IS NOT NULL AND "fileUrl" <> ''` as Array<{id:string;fileUrl:string}>
  for (const row of documents) add('documents.fileUrl', row.id, row.fileUrl)

  const profiles = await client.$queryRaw`SELECT "id", "profileImage" FROM "users" WHERE "profileImage" IS NOT NULL AND "profileImage" <> ''` as Array<{id:string;profileImage:string}>
  for (const row of profiles) add('users.profileImage', row.id, row.profileImage)

  const trucks = await client.$queryRaw`SELECT "id", "image" FROM "trucks" WHERE "image" IS NOT NULL AND "image" <> ''` as Array<{id:string;image:string}>
  for (const row of trucks) add('trucks.image', row.id, row.image)

  const jsonSources = [
    ['workshop_job_cards', 'items'], ['workshop_job_cards', 'checklist'],
    ['maintenance_records', 'attachments'], ['trailer_maintenance_records', 'attachments'],
  ] as const
  for (const [table, column] of jsonSources) {
    try {
      const rows = table === 'workshop_job_cards' && column === 'items'
        ? await client.$queryRaw`SELECT "id", "items" AS value FROM "workshop_job_cards" WHERE "items"::text LIKE ${'%organizations/%'}` as Array<{id:string;value:unknown}>
        : table === 'workshop_job_cards'
          ? await client.$queryRaw`SELECT "id", "checklist" AS value FROM "workshop_job_cards" WHERE "checklist"::text LIKE ${'%organizations/%'}` as Array<{id:string;value:unknown}>
          : table === 'maintenance_records'
            ? await client.$queryRaw`SELECT "id", "attachments" AS value FROM "maintenance_records" WHERE "attachments"::text LIKE ${'%organizations/%'}` as Array<{id:string;value:unknown}>
            : await client.$queryRaw`SELECT "id", "attachments" AS value FROM "trailer_maintenance_records" WHERE "attachments"::text LIKE ${'%organizations/%'}` as Array<{id:string;value:unknown}>
      for (const row of rows) add(table + '.' + column, row.id, JSON.stringify(row.value))
    } catch (error) {
      if (!(error instanceof Error && /does not exist|relation .* not found/i.test(error.message))) throw error
    }
  }

  const signatures = await client.$queryRaw`SELECT "id", "technicianSignature" AS value FROM "workshop_job_cards" WHERE "technicianSignature" LIKE ${'%organizations/%'} UNION ALL SELECT "id", "supervisorSignature" FROM "workshop_job_cards" WHERE "supervisorSignature" LIKE ${'%organizations/%'} UNION ALL SELECT "id", "driverSignature" FROM "workshop_job_cards" WHERE "driverSignature" LIKE ${'%organizations/%'}` as Array<{id:string;value:string}>
  for (const row of signatures) add('workshop_job_cards.signatures', row.id, row.value)

  try {
    const evidence = await client.$queryRaw`SELECT "id", "evidenceUrl" FROM "tire_lifecycle_events" WHERE "evidenceUrl" IS NOT NULL AND "evidenceUrl" <> ''` as Array<{id:string;evidenceUrl:string}>
    for (const row of evidence) add('tire_lifecycle_events.evidenceUrl', row.id, row.evidenceUrl)
  } catch (error) {
    if (!(error instanceof Error && /does not exist|relation .* not found/i.test(error.message))) throw error
  }

  result.scanned = references.length
  const uniqueKeys = [...new Set(references.map(item => item.key))]
  const outcomes = new Map<string, string>()
  for (let offset = 0; offset < uniqueKeys.length; offset += 8) {
    await Promise.all(uniqueKeys.slice(offset, offset + 8).map(async key => {
      try {
        if (!isSafeOrganizationObjectKey(key, organizationId)) throw new Error('Pointer belongs to a different organization or has an invalid storage key')
        const object = await getOrganizationObject(key)
        if (!object.body.length) throw new Error('Object is empty')
        outcomes.set(key, '')
      } catch (error) {
        outcomes.set(key, error instanceof Error ? error.message.slice(0, 180) : 'Object could not be read')
      }
    }))
  }
  for (const reference of references) {
    const objectReason = outcomes.get(reference.key)
    const reason = !reference.hasScheme
      ? (objectReason && objectReason !== '' ? objectReason + '; database pointer is missing the required s3:// scheme' : 'Database pointer is missing the required s3:// scheme')
      : objectReason
    if (reference.hasScheme && reason === '') result.verified++
    else {
      result.missing++
      result.failures.push({ source: reference.source, id: reference.id, key: reference.key, reason: reason || 'Object could not be verified' })
    }
  }

  // Optional inventory comparison identifies unreferenced objects for review.
  // Never delete these automatically: an unreferenced object may be a recent
  // upload whose database transaction is still being completed.
  try {
    const objectKeys = await listOrganizationObjectKeys(organizationId)
    const referencedKeys = new Set(references.map(reference => reference.key))
    const orphanKeys = objectKeys.filter(key => !referencedKeys.has(key))
    result.listedObjects = objectKeys.length
    result.orphaned = orphanKeys.length
    result.orphanKeys = orphanKeys.slice(0, 100)
  } catch (error) {
    result.listingError = error instanceof Error ? error.message.slice(0, 180) : 'Bucket object inventory is unavailable'
  }
  return result
}
