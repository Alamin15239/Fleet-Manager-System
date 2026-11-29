import { Pool } from 'pg'

/**
 * The Prisma 8 compatibility client's raw-template bridge is not compatible
 * with the current Composer runtime (collectParamRefs is undefined). Storage
 * migration uses only parameterized SQL, so give it a small pg adapter rather
 * than routing these statements through the ORM compatibility layer.
 */
export function createStorageMigrationDatabase(connectionString: string) {
  const pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 })

  const compile = (strings: TemplateStringsArray, values: unknown[]) => {
    let text = strings[0]
    for (let index = 0; index < values.length; index++) {
      text += `$${index + 1}${strings[index + 1]}`
    }
    return { text, values }
  }

  return {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
      pool.query(compile(strings, values)).then(result => result.rows),
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
      pool.query(compile(strings, values)).then(result => result.rowCount ?? 0),
    close: () => pool.end(),
  }
}
