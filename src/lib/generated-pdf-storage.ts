import { apiFetch } from '@/lib/api'

export async function persistGeneratedPdf(input: {
  type: 'maintenance' | 'purchase-invoice'
  entityId: string
  fileName: string
  blob: Blob
}) {
  const form = new FormData()
  form.set('type', input.type)
  form.set('entityId', input.entityId)
  form.set('generated', 'true')
  form.set('file', input.blob, input.fileName)
  const response = await apiFetch('/api/upload', { method: 'POST', body: form })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || 'Could not save the generated PDF to storage')
  return body
}
