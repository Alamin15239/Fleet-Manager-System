export function summarizeGraphErrorResponse(input: {
  status: number
  body?: string
  requestId?: string | null
  clientRequestId?: string | null
  location?: string | null
}) {
  let graphCode: string | null = null
  let graphMessage: string | null = null
  if (input.body) {
    try {
      const parsed = JSON.parse(input.body) as { error?: { code?: unknown; message?: unknown } }
      if (typeof parsed.error?.code === 'string') graphCode = parsed.error.code.slice(0, 100)
      if (typeof parsed.error?.message === 'string') {
        graphMessage = parsed.error.message
          .replace(/[\r\n\t]+/g, ' ')
          .replace(/\b(access_token|refresh_token|client_secret|client_assertion|sig)=([^&\s]+)/gi, '$1=[redacted]')
          .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
          .slice(0, 180)
      }
    } catch {
      // Ignore non-JSON response bodies; never include arbitrary body content in logs.
    }
  }

  let redirectTarget: string | null = null
  if (input.location) {
    try {
      const location = new URL(input.location)
      redirectTarget = location.origin + location.pathname
    } catch {
      redirectTarget = 'present-but-invalid'
    }
  }

  return [
    `Microsoft Graph HTTP ${input.status}`,
    graphCode ? `code=${graphCode}` : null,
    graphMessage ? `message=${graphMessage}` : null,
    input.requestId ? `request-id=${input.requestId.slice(0, 100)}` : null,
    input.clientRequestId ? `client-request-id=${input.clientRequestId.slice(0, 100)}` : null,
    redirectTarget ? `location=${redirectTarget}` : null,
  ].filter(Boolean).join('; ')
}
