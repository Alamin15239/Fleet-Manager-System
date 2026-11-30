import { rawResultColumns, toUnsafeSqlTemplate } from './prisma-raw-template'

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

  it('normalizes Date values before passing them to the raw SQL builder', () => {
    const date = new Date('2026-11-30T12:34:56.789Z')
    const result = toUnsafeSqlTemplate('SELECT $1::timestamp(3)', [date])

    expect(result.values).toEqual(['2026-11-30T12:34:56.789Z'])
  })

  it('normalizes undefined nullable values to SQL NULL', () => {
    const result = toUnsafeSqlTemplate('SELECT $1::text', [undefined])

    expect(result.values).toEqual([null])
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


describe('rawResultColumns', () => {
  it('maps explicit aliases and direct column projections to text codecs', () => {
    expect(rawResultColumns('SELECT current_database() AS database_name, pg_database_size(current_database())::bigint AS size_bytes FROM pg_database'))
      .toEqual({ database_name: 'pg/text@1', size_bytes: 'pg/text@1' })
    expect(rawResultColumns('SELECT "id" FROM "organizations" WHERE "isPrimary" = TRUE'))
      .toEqual({ id: 'pg/text@1' })
    expect(rawResultColumns('UPDATE "inventory_items" SET "name" = $1 WHERE "id" = $2 RETURNING "id","name"'))
      .toEqual({ id: 'pg/text@1', name: 'pg/text@1' })
  })

  it('supports scalar SELECT statements without a FROM clause', () => {
    expect(rawResultColumns('SELECT current_database() AS database_name, pg_database_size(current_database())::bigint AS size_bytes'))
      .toEqual({ database_name: 'pg/text@1', size_bytes: 'pg/text@1' })
    expect(rawResultColumns('SELECT 1 AS value;'))
      .toEqual({ value: 'pg/text@1' })
  })

  it('rejects projections whose output names cannot be inferred safely', () => {
    expect(() => rawResultColumns('SELECT * FROM "organizations"')).toThrow('Cannot infer a result column name')
  })
})
