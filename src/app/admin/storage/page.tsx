'use client'

import { useState } from 'react'
import { apiPost } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

type StorageResult = {
  success: boolean
  mode: 'scan' | 'migrate' | 'verify'
  totals: Record<string, number>
  organizations: Array<{
    organization: string
    scanned: number
    planned?: number
    migrated?: number
    skipped?: number
    failed?: number
    verified?: number
    missing?: number
    failures: Array<{ type?: string; source?: string; id: string; key?: string; reason: string }>
    remaining?: Record<string, number>
    sources?: Record<string, number>
  }>
  note?: string
}

export default function StorageIntegrityPage() {
  const [result, setResult] = useState<StorageResult | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState<'scan' | 'verify' | 'migrate' | null>(null)

  const run = async (mode: 'scan' | 'verify' | 'migrate') => {
    setLoading(mode)
    setError('')
    try {
      const response = await apiPost('/api/admin/storage-migration', {
        execute: mode === 'migrate',
        verify: mode === 'verify',
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Storage operation failed')
      setResult(body as StorageResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Storage operation failed')
    } finally {
      setLoading(null)
    }
  }

  const planned = result?.mode === 'scan' ? Number(result.totals.planned || 0) : 0
  const canMigrate = Boolean(result?.mode === 'scan' && result.success && planned > 0)

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 md:p-8">
      <div>
        <h1 className="text-2xl font-bold">Storage integrity</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Scan legacy file references, migrate eligible embedded files, and verify every saved object pointer against the shared bucket.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Safe migration sequence</CardTitle>
          <CardDescription>
            Scan is read-only. Migration uploads and reads back each file before changing its database pointer. Verification is read-only and checks the actual bucket object.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button onClick={() => void run('scan')} disabled={loading !== null}>
            {loading === 'scan' ? 'Scanning…' : '1. Scan'}
          </Button>
          <Button variant="outline" onClick={() => void run('verify')} disabled={loading !== null}>
            {loading === 'verify' ? 'Verifying…' : '2. Verify bucket objects'}
          </Button>
          <Button variant="destructive" onClick={() => void run('migrate')} disabled={loading !== null || !canMigrate}>
            {loading === 'migrate' ? 'Migrating…' : '3. Migrate eligible files'}
          </Button>
        </CardContent>
      </Card>

      {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</div>}

      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="capitalize">{result.mode} result</CardTitle>
            <CardDescription>{result.note}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {Object.entries(result.totals).map(([key, value]) => (
                <div key={key} className="rounded-lg border p-3">
                  <div className="text-xs text-muted-foreground">{key}</div>
                  <div className="mt-1 text-xl font-semibold tabular-nums">{Number(value).toLocaleString()}</div>
                </div>
              ))}
            </div>
            {result.organizations.map((organization) => (
              <section key={organization.organization} className="space-y-2 rounded-lg border p-3">
                <h2 className="font-semibold">{organization.organization}</h2>
                <div className="text-sm text-muted-foreground">
                  Scanned {organization.scanned} · Planned {organization.planned ?? 0} · Migrated {organization.migrated ?? 0} · Verified {organization.verified ?? 0} · Missing {organization.missing ?? 0} · Failed {organization.failed ?? 0}
                </div>
                {organization.sources && <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(organization.sources, null, 2)}</pre>}
                {organization.remaining && <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(organization.remaining, null, 2)}</pre>}
                {organization.failures.length > 0 && <pre className="overflow-x-auto rounded bg-destructive/5 p-3 text-xs text-destructive">{JSON.stringify(organization.failures, null, 2)}</pre>}
              </section>
            ))}
          </CardContent>
        </Card>
      )}
    </main>
  )
}
