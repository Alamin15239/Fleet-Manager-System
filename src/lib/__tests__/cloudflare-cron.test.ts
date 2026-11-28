import {
  getCloudflareCronRoute,
  isCloudflareCronEnabled,
} from "../cloudflare-cron";

describe("Cloudflare cron routing", () => {
  it("preserves the existing UTC OneDrive schedule", () => {
    expect(getCloudflareCronRoute("0 3 * * *")).toBe("/api/cron/onedrive-import-watch");
  });

  it("preserves the existing UTC notifications schedule", () => {
    expect(getCloudflareCronRoute("0 4 * * *")).toBe("/api/cron/notifications");
  });

  it("preserves the existing UTC storage cleanup schedule", () => {
    expect(getCloudflareCronRoute("15 4 * * *")).toBe("/api/cron/storage-cleanup");
  });

  it("does not dispatch unknown schedules", () => {
    expect(getCloudflareCronRoute("0 5 * * *")).toBeUndefined();
  });

  it("keeps cron jobs disabled unless explicitly enabled", () => {
    expect(isCloudflareCronEnabled(undefined)).toBe(false);
    expect(isCloudflareCronEnabled("false")).toBe(false);
    expect(isCloudflareCronEnabled("true")).toBe(true);
  });
});
