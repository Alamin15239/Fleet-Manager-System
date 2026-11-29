'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiDelete, apiGet, apiPost } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

type StoredArtifact = { id: string; title: string; type: string; module: string; category: string; size: number; createdAt: string; validPointer: boolean; url: string | null; inlineUrl: string | null }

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
    listedObjects?: number
    orphaned?: number
    orphanKeys?: string[]
    listingError?: string
  }>
  note?: string
}

export default function StorageIntegrityPage() {
  const [result, setResult] = useState<StorageResult | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState<'scan' | 'verify' | 'migrate' | null>(null)
  const [artifacts, setArtifacts] = useState<StoredArtifact[]>([])
  const [archiveLoading, setArchiveLoading] = useState(false)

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


  const loadArtifacts = useCallback(async () => {
    setArchiveLoading(true)
    setError('')
    try {
      const response = await apiGet('/api/storage/artifacts')
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not list archived files')
      setArtifacts(body.artifacts || [])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not list archived files')
    } finally {
      setArchiveLoading(false)
    }
  }, [])

  const deleteArtifact = async (artifact: StoredArtifact) => {
    if (!artifact.validPointer || !window.confirm(`Delete archived file "${artifact.title}"?`)) return
    try {
      const response = await apiDelete('/api/upload/' + artifact.id)
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error || 'Could not delete archived file')
      await loadArtifacts()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete archived file')
    }
  }

  useEffect(() => {
    void loadArtifacts()
  }, [loadArtifacts])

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
                  Scanned {organization.scanned} · Planned {organization.planned ?? 0} · Migrated {organization.migrated ?? 0} · Verified {organization.verified ?? 0} · Missing {organization.missing ?? 0} · Failed {organization.failed ?? 0} · Bucket objects {organization.listedObjects ?? 'not listed'} · Unreferenced {organization.orphaned ?? 'not checked'}
                </div>
                {organization.sources && <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(organization.sources, null, 2)}</pre>}
                {organization.remaining && <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(organization.remaining, null, 2)}</pre>}
                {organization.listingError && <p className="text-xs text-amber-700">Bucket inventory listing unavailable: {organization.listingError}</p>}
                {(organization.orphanKeys?.length || 0) > 0 && <pre className="overflow-x-auto rounded bg-amber-500/5 p-3 text-xs">Unreferenced bucket objects (first 100): {JSON.stringify(organization.orphanKeys, null, 2)}</pre>}
                {organization.failures.length > 0 && <pre className="overflow-x-auto rounded bg-destructive/5 p-3 text-xs text-destructive">{JSON.stringify(organization.failures, null, 2)}</pre>}
              </section>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Archived imports and reports</CardTitle>
          <CardDescription>These records point to files in the shared bucket. View, download or delete uses the saved organization-scoped object reference.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-muted-foreground">{artifacts.length} recent archived files</span>
            <Button size="sm" variant="outline" onClick={() => void loadArtifacts()} disabled={archiveLoading}>
              {archiveLoading ? 'Refreshing…' : 'Refresh archive'}
            </Button>
          </div>
          {artifacts.length === 0 ? <p className="rounded-lg border p-4 text-sm text-muted-foreground">No archived imports or reports found in this organization.</p> : artifacts.map(artifact => (
            <div key={artifact.id} className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="truncate font-medium">{artifact.title}</div>
                <div className="mt-1 text-xs text-muted-foreground">{artifact.module} · {artifact.category} · {(artifact.size / 1024).toFixed(1)} KB · {new Date(artifact.createdAt).toLocaleString()}</div>
                {!artifact.validPointer && <div className="mt-1 text-xs text-destructive">Invalid or cross-organization database pointer</div>}
              </div>
              <div className="flex shrink-0 items-center gap-3 text-sm">
                {artifact.validPointer && artifact.inlineUrl && <a href={artifact.inlineUrl} target="_blank" rel="noreferrer" className="text-primary underline">View</a>}
                {artifact.validPointer && artifact.url && <a href={artifact.url} className="text-primary underline">Download</a>}
                <Button size="sm" variant="destructive" disabled={!artifact.validPointer} onClick={() => void deleteArtifact(artifact)}>Delete</Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </main>
  )
}
