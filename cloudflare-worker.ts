// OpenNext generates this module during `opennextjs-cloudflare build`.
// @ts-ignore generated build artifact
import openNextWorker from "./.open-next/worker.js";
import { getCloudflareCronRoute, isCloudflareCronEnabled } from "./src/lib/cloudflare-cron";
import { runInCloudflareWorkerRequest } from "./src/lib/cloudflare-request-context";

type PreviewEnv = {
  CRON_SECRET?: string;
  ENABLE_CRON_JOBS?: string;
};

type WorkerContext = {
  waitUntil(promise: Promise<unknown>): void;
};

type ScheduledController = {
  cron: string;
  scheduledTime: number;
};

const handler = openNextWorker as unknown as {
  fetch(request: Request, env: PreviewEnv, ctx: WorkerContext): Promise<Response>;
};

async function dispatchCron(
  controller: ScheduledController,
  env: PreviewEnv,
  ctx: WorkerContext,
) {
  if (!isCloudflareCronEnabled(env.ENABLE_CRON_JOBS)) {
    console.info("Preview cron dispatch skipped; ENABLE_CRON_JOBS is not true.");
    return;
  }

  const path = getCloudflareCronRoute(controller.cron);
  if (!path) {
    console.warn("No cron route is configured for schedule:", controller.cron);
    return;
  }

  if (!env.CRON_SECRET) {
    console.error("Cron dispatch is enabled but CRON_SECRET is missing.");
    return;
  }

  const request = new Request("https://fleet-manager-preview.internal" + path, {
    method: "GET",
    headers: { authorization: "Bearer " + env.CRON_SECRET },
  });
  const response = await runInCloudflareWorkerRequest(() => handler.fetch(request, env, ctx));
  if (!response.ok) {
    console.error("Cron route failed:", path, response.status);
    throw new Error("Cron route returned HTTP " + response.status);
  }
}

export default {
  fetch(request: Request, env: PreviewEnv, ctx: WorkerContext) {
    return runInCloudflareWorkerRequest(() => handler.fetch(request, env, ctx));
  },

  scheduled(controller: ScheduledController, env: PreviewEnv, ctx: WorkerContext) {
    ctx.waitUntil(dispatchCron(controller, env, ctx));
  },
};
