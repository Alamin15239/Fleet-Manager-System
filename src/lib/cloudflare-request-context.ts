import { AsyncLocalStorage } from "node:async_hooks";

type CloudflareRequestContext = {
  runtime: "cloudflare-workers";
};

const cloudflareRequestStorage = new AsyncLocalStorage<CloudflareRequestContext>();

/**
 * Marks work initiated by the Cloudflare Worker entrypoint. The marker is
 * request-scoped (not a mutable module-level flag), so concurrent requests
 * cannot affect one another.
 */
export function runInCloudflareWorkerRequest<T>(operation: () => T): T {
  return cloudflareRequestStorage.run({ runtime: "cloudflare-workers" }, operation);
}

export function isCloudflareWorkerRequest(): boolean {
  return cloudflareRequestStorage.getStore()?.runtime === "cloudflare-workers";
}

/**
 * Until per-request Prisma connections and disposal are implemented, fail
 * closed rather than accidentally reusing the Node/Vercel process-global
 * Prisma clients or writing lazy schema DDL through the production binding.
 */
export function assertDatabaseRuntimeSupported(): void {
  if (isCloudflareWorkerRequest()) {
    throw new Error(
      "Database access is disabled in the Cloudflare preview until request-scoped primary and tenant Prisma connections are implemented.",
    );
  }
}
