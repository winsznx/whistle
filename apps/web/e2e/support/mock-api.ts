import type { Page, Route } from "@playwright/test";
import type { SseEvent, World } from "./world";

export const API_ORIGIN = "127.0.0.1:8099";

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify(body),
  });
}

function sseBody(events: SseEvent[], retryMs: number): string {
  const lines = [`retry: ${retryMs}`, ""];
  events.forEach((e, i) => {
    lines.push(`id: ${i + 1}`, `event: ${e.type}`, `data: ${JSON.stringify(e.data)}`, "");
  });
  return `${lines.join("\n")}\n`;
}

/**
 * Serves `world` for every API request. SSE events queued in `world.sse` are delivered on the next stream (re)connect,
 * so a test can push events by appending to `world.sse`.
 */
export async function mockApi(page: Page, world: World): Promise<void> {
  await page.route(`**://${API_ORIGIN}/v1/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/v1/, "");
    const method = route.request().method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST" } });
    if (world.apiDown) return route.abort("connectionrefused");

    if (path === "/stream") {
      const events = world.sse.splice(0, world.sse.length);
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*", "cache-control": "no-store" }, body: sseBody(events, 400) });
    }
    if (path === "/matches") return json(route, 200, world.matches);
    const matchMatch = path.match(/^\/matches\/(\d+)(\/timeline)?$/);
    if (matchMatch) {
      const id = Number(matchMatch[1]);
      if (matchMatch[2]) return json(route, 200, world.timeline[id] ?? []);
      const m = world.match[id];
      return m ? json(route, 200, m) : json(route, 404, { error: { code: "not_found", message: "match not found" } });
    }
    if (path === "/evidence") return world.evidence ? json(route, 200, world.evidence) : json(route, 404, { error: { code: "not_found", message: "no evidence" } });
    if (path === "/health") return world.health ? json(route, 200, world.health) : json(route, 503, { error: { code: "unavailable", message: "no health" } });
    if (path === "/guided-run/current") return world.guidedCurrent ? json(route, 200, world.guidedCurrent) : json(route, 404, { error: { code: "not_found", message: "no guided run" } });
    if (path === "/guided-run" && method === "POST") {
      if (world.guidedStart.status === 200) world.guidedCurrent = world.guidedStart.body;
      return json(route, world.guidedStart.status, world.guidedStart.body);
    }
    if (path === "/bets") {
      const address = url.searchParams.get("address")?.toLowerCase();
      const match = url.searchParams.get("match");
      const items = world.bets.filter((b) => {
        const r = b as { bettor: string; matchId: number };
        if (address && r.bettor.toLowerCase() !== address) return false;
        if (match && String(r.matchId) !== match) return false;
        return true;
      });
      return json(route, 200, { items, next: null });
    }
    if (path === "/transactions") {
      const cursor = url.searchParams.get("cursor");
      return json(route, 200, cursor ? { items: [], next: null } : world.transactions);
    }
    return json(route, 404, { error: { code: "not_found", message: path } });
  });

  await page.route("**/evidence.json", (route) =>
    world.staticEvidence ? json(route, 200, world.staticEvidence) : route.fulfill({ status: 404, body: "not found" }),
  );
}
