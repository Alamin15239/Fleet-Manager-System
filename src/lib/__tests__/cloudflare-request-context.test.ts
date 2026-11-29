import {
  assertDatabaseRuntimeSupported,
  isCloudflareWorkerRequest,
  runInCloudflareWorkerRequest,
} from "../cloudflare-request-context";

describe("Cloudflare request database safety boundary", () => {
  it("does not mark ordinary Node/Vercel work as a Worker request", () => {
    expect(isCloudflareWorkerRequest()).toBe(false);
    expect(() => assertDatabaseRuntimeSupported()).not.toThrow();
  });

  it("fails closed for database access in a Worker request", async () => {
    await runInCloudflareWorkerRequest(async () => {
      expect(isCloudflareWorkerRequest()).toBe(true);
      expect(() => assertDatabaseRuntimeSupported()).toThrow(
        "Database access is disabled in the Cloudflare preview",
      );
    });
    expect(isCloudflareWorkerRequest()).toBe(false);
  });

  it("isolates concurrent request context", async () => {
    const [worker, node] = await Promise.all([
      runInCloudflareWorkerRequest(async () => {
        await Promise.resolve();
        return isCloudflareWorkerRequest();
      }),
      Promise.resolve().then(() => isCloudflareWorkerRequest()),
    ]);
    expect(worker).toBe(true);
    expect(node).toBe(false);
  });
});
