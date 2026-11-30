export function param(value: unknown, options: { codecId: string }) {
  return { __prismaParam: true, value, codecId: options.codecId }
}
