jest.mock('@prisma/orm-postgres/relational-core/expression', () => ({
  param: jest.fn((value, options) => ({ value, ...options })),
}))

import { param } from '@prisma/orm-postgres/relational-core/expression'
import { nullableFloat, nullableInt, nullableText } from '@/lib/prisma-raw-params'

describe('Prisma ORM raw SQL nullable parameters', () => {
  beforeEach(() => jest.clearAllMocks())

  it('binds null text with the PostgreSQL text codec', () => {
    expect(nullableText(null)).toEqual({ value: null, codecId: 'pg/text@1' })
    expect(param).toHaveBeenCalledWith(null, { codecId: 'pg/text@1' })
  })

  it('binds null floating-point values with the PostgreSQL float8 codec', () => {
    expect(nullableFloat(undefined)).toEqual({ value: null, codecId: 'pg/float8@1' })
    expect(param).toHaveBeenCalledWith(null, { codecId: 'pg/float8@1' })
  })

  it('binds null integer values with the PostgreSQL int4 codec', () => {
    expect(nullableInt(null)).toEqual({ value: null, codecId: 'pg/int4@1' })
    expect(param).toHaveBeenCalledWith(null, { codecId: 'pg/int4@1' })
  })

  it('passes supported non-null primitives through unchanged', () => {
    expect(nullableText('invoice-123')).toBe('invoice-123')
    expect(nullableFloat(12.5)).toBe(12.5)
    expect(nullableInt(42000)).toBe(42000)
    expect(param).not.toHaveBeenCalled()
  })
})
