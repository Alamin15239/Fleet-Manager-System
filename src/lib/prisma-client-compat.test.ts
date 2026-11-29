import { toUnsafeSqlTemplate } from './prisma-client-compat'

describe('toUnsafeSqlTemplate', () => {
  it('converts numbered PostgreSQL placeholders into ordered bound parameters', () => {
    const result = toUnsafeSqlTemplate(
      'SELECT $1::text, $2::integer, $1',
      ['truck-01', 42],
    )

    expect(Array.from(result.strings)).toEqual(['SELECT ', '::text, ', '::integer, ', ''])
    expect(result.values).toEqual(['truck-01', 42, 'truck-01'])
    expect(result.strings.raw).toEqual(Array.from(result.strings))
  })

  it('ignores placeholder-like text inside strings, identifiers, comments and dollar-quoted bodies', () => {
    const sql = [
      "SELECT '$1', \"$2\", $1",
      '-- $2 is only a comment',
      '/* outer $3 /* nested $4 */ still comment */',
      'DO $body$ BEGIN RAISE NOTICE \'$5\'; END $body$;',
      'WHERE id = $2',
    ].join('\n')

    const result = toUnsafeSqlTemplate(sql, ['first', 'second'])

    expect(result.values).toEqual(['first', 'second'])
    expect(Array.from(result.strings).join('?')).toContain("SELECT '$1', \"$2\", ?")
    expect(Array.from(result.strings).join('?')).toContain('WHERE id = ?')
  })

  it('supports repeated and out-of-order placeholders without changing their values', () => {
    const result = toUnsafeSqlTemplate('SELECT $2, $1, $2', ['first', 'second'])

    expect(result.values).toEqual(['second', 'first', 'second'])
    expect(Array.from(result.strings)).toEqual(['SELECT ', ', ', ', ', ''])
  })

  it('rejects missing parameter values', () => {
    expect(() => toUnsafeSqlTemplate('SELECT $2', ['only-one']))
      .toThrow('Raw SQL placeholder $2 has no matching parameter value')
  })

  it('rejects unused values when the SQL has no placeholders', () => {
    expect(() => toUnsafeSqlTemplate('SELECT 1 -- $1', ['unused']))
      .toThrow('query contains no PostgreSQL parameter placeholders')
  })
})
