import { getRouterParam, readBody, setResponseHeader, type H3Event } from "h3";
import {
  ensureAuthHeaderOnPrivateApi,
  forwardAuthAndFetch,
  serviceEndpoint,
} from "./http";

export function forwardNativeWalk(
  event: H3Event,
  method: "GET" | "POST",
  suffix = "",
) {
  ensureAuthHeaderOnPrivateApi(event);
  const tour = encodeURIComponent(getRouterParam(event, "tourId")!);
  const display = suffix === "";
  if (display) setResponseHeader(event, "Cache-Control", "private, no-store");
  return (async () => {
    const body = method === "POST" ? await readBody(event) : undefined;
    return forwardAuthAndFetch(
      event,
      serviceEndpoint(
        "PG_API_LIST_TOURS_URL",
        "/tours/",
        `${tour}/walk${suffix}`,
      ),
      {
        method,
        retry: 0,
        ...(method === "POST" ? { body } : {}),
        ...(display && body?.action === "CONTINUE" ? { timeout: 200_000 } : {}),
        headers: {
          "X-Tour-Contract-Version": "3",
          ...(display ? { "X-Walk-Response": "display" } : {}),
          ...(display && method === "POST"
            ? { "X-Walk-Prepare": "async" }
            : {}),
        },
        ...(display
          ? {
              onResponse: ({ response }) => {
                if (!response.ok) return;
                const controls = response.headers.get("X-Walk-Controls");
                if (controls !== null)
                  setResponseHeader(event, "X-Walk-Controls", controls);
              },
            }
          : {}),
      },
    );
  })();
}
