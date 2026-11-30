export function toUnsafeSqlTemplate(sql: string, values: unknown[]): {
  strings: TemplateStringsArray
  values: unknown[]
} {
  const segments: string[] = []
  const parameters: unknown[] = []
  let current = ''
  let index = 0
  let state: 'normal' | 'single' | 'double' | 'line-comment' | 'block-comment' = 'normal'
  let blockDepth = 0
  let dollarQuote: string | null = null

  while (index < sql.length) {
    if (dollarQuote) {
      if (sql.startsWith(dollarQuote, index)) {
        current += dollarQuote
        index += dollarQuote.length
        dollarQuote = null
      } else {
        current += sql[index++]
      }
      continue
    }

    const char = sql[index]
    const next = sql[index + 1]

    if (state === 'single') {
      current += char
      index++
      if (char === '\\' && index < sql.length) {
        current += sql[index++]
      } else if (char === "'" && next === "'") {
        current += next
        index++
      } else if (char === "'") {
        state = 'normal'
      }
      continue
    }

    if (state === 'double') {
      current += char
      index++
      if (char === '"' && next === '"') {
        current += next
        index++
      } else if (char === '"') {
        state = 'normal'
      }
      continue
    }

    if (state === 'line-comment') {
      current += char
      index++
      if (char === '\n') state = 'normal'
      continue
    }

    if (state === 'block-comment') {
      if (char === '/' && next === '*') {
        current += '/*'
        index += 2
        blockDepth++
      } else if (char === '*' && next === '/') {
        current += '*/'
        index += 2
        blockDepth--
        if (blockDepth === 0) state = 'normal'
      } else {
        current += char
        index++
      }
      continue
    }

    if (char === "'") {
      state = 'single'
      current += char
      index++
      continue
    }
    if (char === '"') {
      state = 'double'
      current += char
      index++
      continue
    }
    if (char === '-' && next === '-') {
      state = 'line-comment'
      current += '--'
      index += 2
      continue
    }
    if (char === '/' && next === '*') {
      state = 'block-comment'
      blockDepth = 1
      current += '/*'
      index += 2
      continue
    }

    if (char === '$') {
      const dollarDelimiter = sql.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0]
      if (dollarDelimiter) {
        dollarQuote = dollarDelimiter
        current += dollarDelimiter
        index += dollarDelimiter.length
        continue
      }

      const placeholder = sql.slice(index).match(/^\$(\d+)/)?.[1]
      if (placeholder) {
        const parameterIndex = Number(placeholder)
        if (parameterIndex < 1 || parameterIndex > values.length) {
          throw new Error('Raw SQL placeholder $' + placeholder + ' has no matching parameter value')
        }
        segments.push(current)
        current = ''
        const value = values[parameterIndex - 1]
        parameters.push(value instanceof Date ? value.toISOString() : value === undefined ? null : value)
        index += placeholder.length + 1
        continue
      }
    }

    current += char
    index++
  }

  segments.push(current)
  if (parameters.length === 0 && values.length > 0) {
    throw new Error('Raw SQL values were provided, but the query contains no PostgreSQL parameter placeholders')
  }

  const strings = Object.assign(segments, { raw: segments.slice() }) as unknown as TemplateStringsArray
  return { strings, values: parameters }
}


/**
 * Infer result column labels for the legacy Prisma raw-query compatibility API.
 * The current application uses simple SELECT lists with explicit aliases or
 * direct column references. Refuse ambiguous projections rather than silently
 * returning malformed row objects.
 */
export function rawResultColumns(sql: string): Record<string, string> {
  // PostgreSQL permits scalar SELECT statements without FROM, e.g.
  // SELECT current_database(), pg_database_size(current_database()).
  // Capture the projection up to FROM when present, otherwise to the end.
  const selectMatch = sql.match(/\bselect\b([\s\S]*?)(?:\bfrom\b|$)/i)
  const returningMatch = sql.match(/\breturning\b([\s\S]*?)(?:;\s*$|$)/i)
  const projection = (selectMatch?.[1] ?? returningMatch?.[1])?.replace(/;\s*$/, '').trim()
  if (!projection) throw new Error('Raw SQL must contain a SELECT or RETURNING projection')
  const expressions: string[] = []
  let current = ''
  let depth = 0
  let quote: "'" | '"' | null = null
  for (let i = 0; i < projection.length; i++) {
    const ch = projection[i]
    if (quote) {
      current += ch
      if (ch === quote && projection[i + 1] === quote) current += projection[++i]
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') { quote = ch; current += ch; continue }
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { expressions.push(current.trim()); current = ''; continue }
    current += ch
  }
  if (current.trim()) expressions.push(current.trim())

  const result: Record<string, string> = {}
  for (const expression of expressions) {
    const alias = expression.match(/\s+AS\s+(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_$]*))\s*$/i)
    const direct = expression.match(/^(?:(?:"?[A-Za-z_][A-Za-z0-9_$]*"?)\.)?"?([A-Za-z_][A-Za-z0-9_$]*)"?$/)
    const name = alias?.[1] ?? alias?.[2] ?? direct?.[1]
    if (!name || name === '*') throw new Error('Cannot infer a result column name from raw SQL projection: ' + expression)
    result[name] = 'pg/text@1'
  }
  if (!Object.keys(result).length) throw new Error('Raw SELECT has no result columns')
  return result
}
