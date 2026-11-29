import { apiFetch } from '@/lib/api'

export type GeneratedReportModule =
  | 'tire-report-downloads'
  | 'maintenance-report-downloads'
  | 'purchase-invoice-report-downloads'
  | 'job-card-report-downloads'

export async function persistGeneratedReport(input: {
  module: GeneratedReportModule
  fileName: string
  blob: Blob
}) {
  const form = new FormData()
  form.set('module', input.module)
  form.set('file', input.blob, input.fileName)
  const response = await apiFetch('/api/storage/artifacts', { method: 'POST', body: form })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || 'Could not save the generated report to shared storage')
  return body as { id: string; url: string; fileName: string; size: number }
}
