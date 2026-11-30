export const param = jest.fn((value: unknown, options: { codecId: string }) => ({
  value,
  codecId: options.codecId,
}))
