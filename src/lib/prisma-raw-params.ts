import { param } from '@prisma/orm-postgres/relational-core/expression'

/** Give nullable values an explicit PostgreSQL type for Prisma ORM 8 raw SQL. */
export const nullableText = (value: string | null | undefined) =>
  value == null ? param(null, { codecId: 'pg/text@1' }) : value

export const nullableFloat = (value: number | null | undefined) =>
  value == null ? param(null, { codecId: 'pg/float8@1' }) : value

export const nullableInt = (value: number | null | undefined) =>
  value == null ? param(null, { codecId: 'pg/int4@1' }) : value
