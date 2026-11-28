export const CLOUDFLARE_CRON_ROUTES: Readonly<Record<string, string>> = {
  "0 3 * * *": "/api/cron/onedrive-import-watch",
  "0 4 * * *": "/api/cron/notifications",
  "15 4 * * *": "/api/cron/storage-cleanup",
};

export function getCloudflareCronRoute(schedule: string): string | undefined {
  return CLOUDFLARE_CRON_ROUTES[schedule];
}

export function isCloudflareCronEnabled(value: string | undefined): boolean {
  return value === "true";
}
