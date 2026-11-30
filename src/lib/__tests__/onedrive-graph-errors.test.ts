import { summarizeGraphErrorResponse } from '@/lib/onedrive-graph-errors'

describe('Microsoft Graph error diagnostics', () => {
  it('extracts useful Graph response details and request identifiers', () => {
    expect(summarizeGraphErrorResponse({
      status: 308,
      body: JSON.stringify({ error: { code: 'PermanentRedirect', message: 'Use the returned endpoint' } }),
      requestId: 'request-123',
      clientRequestId: 'client-456',
      location: 'https://graph.microsoft.com/v1.0/drive/items/abc/content?token=must-not-appear',
    })).toBe(
      'Microsoft Graph HTTP 308; code=PermanentRedirect; message=Use the returned endpoint; request-id=request-123; client-request-id=client-456; location=https://graph.microsoft.com/v1.0/drive/items/abc/content'
    )
  })

  it('does not expose arbitrary non-JSON response bodies or URL query strings', () => {
    const summary = summarizeGraphErrorResponse({
      status: 308,
      body: 'access_token=secret-value',
      location: 'https://example.com/upload?sig=secret-value',
    })
    expect(summary).toBe('Microsoft Graph HTTP 308; location=https://example.com/upload')
    expect(summary).not.toContain('secret-value')
  })

  it('bounds and normalizes Microsoft error messages', () => {
    const summary = summarizeGraphErrorResponse({
      status: 400,
      body: JSON.stringify({ error: { code: 'BadRequest', message: 'Line one\\nLine two ' + 'x'.repeat(300) } }),
    })
    expect(summary).toContain('message=Line one Line two')
    expect(summary.length).toBeLessThan(250)
  })
})
