import { expect, it, vi } from "vitest";
import { createApp, createRouter, toWebHandler } from "h3";
import type { User } from "firebase/auth";
import { useNativeWalkStore } from "../app/stores/nativeWalkStore";
import { useUserStore } from "../app/stores/userStore";
import read from "../server/api/native-walk/[tourId]/index.get";
import write from "../server/api/native-walk/[tourId]/index.post";
import knowledge from "../server/api/native-walk/[tourId]/knowledge.get";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("ofetch", () => ({ $fetch: upstream }));

const controls = {
  contract_version: 3,
  generation_id: "generation",
  route_revision: "route",
  language: "en",
  revision: 1,
  control_revision: 0,
  scheduling_mode: "manual",
  position_mode: "gps",
  paused: false,
  started: true,
  finished: false,
  eligible_action: null,
  delivery: null,
  offered: false,
};
const display = {
  text: null,
  progress: {
    recorded_at: "2026-11-20T12:00:00Z",
    point: { lat: 47.5, lng: 19.04 },
    reliable: true,
    ambiguous: false,
    reason: null,
  },
  silence_reason: null,
  interesting_points: [
    { id: "library", name: "Library", point: { lat: 47.501, lng: 19.041 } },
  ],
};
const passage = { ...display, text: "The library opened in 1900." };
const delivery = {
  id: "delivery",
  state: "offered",
  evidence_status: "verified",
};

const router = createRouter()
  .get("/api/native-walk/:tourId", read)
  .post("/api/native-walk/:tourId", write)
  .get("/api/native-walk/:tourId/knowledge", knowledge);
const handler = toWebHandler(createApp().use(router.handler));

function setupStore() {
  useUserStore().user = { uid: "owner" } as User;
  const api = vi.fn();
  vi.stubGlobal("useNuxtApp", () => ({ $apiFetch: api }));
  const store = useNativeWalkStore();
  const detach = store.attach("tour");
  return {
    api,
    store,
    cleanup: () => {
      detach();
      vi.unstubAllGlobals();
    },
  };
}

function respond(api: ReturnType<typeof vi.fn>, body: object, header?: string) {
  api.mockImplementationOnce(async (_url, options) => {
    const headers = new Headers();
    if (header !== undefined) headers.set("X-Walk-Controls", header);
    await options.onResponse?.({
      response: { headers, status: 200, ok: true },
    });
    return body;
  });
}

it.each(["GET", "POST"])(
  "negotiates the display body and forwards controls on %s",
  async (method) => {
    vi.stubGlobal("useRuntimeConfig", () => ({
      pgApiBaseUrl: "http://backend.test",
    }));
    try {
      const header = JSON.stringify(controls);
      upstream.mockImplementationOnce(async (_url, options) => {
        await options.onResponse?.({
          response: {
            ok: true,
            headers: new Headers({ "X-Walk-Controls": header }),
          },
        });
        return display;
      });
      const response = await handler(
        new Request("http://frontend.test/api/native-walk/tour", {
          method,
          headers: {
            Authorization: "Bearer fixture",
            "Content-Type": "application/json",
            "Idempotency-Key": "operation",
          },
          ...(method === "POST"
            ? {
                body: JSON.stringify({
                  action: "CONTINUE",
                  operation_id: "operation",
                }),
              }
            : {}),
        }),
      );
      const [url, options] = upstream.mock.lastCall!;
      expect(url).toBe("http://backend.test/tours/tour/walk");
      expect(options.headers.get("X-Walk-Response")).toBe("display");
      expect(options.headers.get("X-Tour-Contract-Version")).toBe("3");
      expect(options.headers.get("Idempotency-Key")).toBe("operation");
      if (method === "POST")
        expect(options.body).toEqual({
          action: "CONTINUE",
          operation_id: "operation",
        });
      expect(response.headers.get("X-Walk-Controls")).toBe(header);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toEqual(display);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("leaves the knowledge exchange on its own contract", async () => {
  vi.stubGlobal("useRuntimeConfig", () => ({
    pgApiBaseUrl: "http://backend.test",
  }));
  try {
    const result = { generation_id: "generation", subjects: [] };
    upstream.mockResolvedValueOnce(result);
    const response = await handler(
      new Request("http://frontend.test/api/native-walk/tour/knowledge", {
        headers: { Authorization: "Bearer fixture" },
      }),
    );
    const [url, options] = upstream.mock.lastCall!;
    expect(url).toBe("http://backend.test/tours/tour/walk/knowledge");
    expect(options.headers.has("X-Walk-Response")).toBe(false);
    expect(options.onResponse).toBeUndefined();
    expect(await response.json()).toEqual(result);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("recovers the same text and delivery ID through GET without creating an offer", async () => {
  const { api, store, cleanup } = setupStore();
  try {
    respond(api, display, JSON.stringify(controls));
    await store.load();
    respond(
      api,
      passage,
      JSON.stringify({ ...controls, revision: 2, delivery, offered: true }),
    );
    const result = await store.send("CONTINUE");
    expect(result.offered_delivery).toEqual({
      ...delivery,
      text: passage.text,
    });
    expect(result.active_delivery).toEqual(result.offered_delivery);
    respond(
      api,
      passage,
      JSON.stringify({ ...controls, revision: 2, delivery }),
    );
    await store.load();
    expect(store.view?.active_delivery).toEqual(result.active_delivery);
    expect(store.view?.offered_delivery).toBeNull();
    expect(store.view?.progress).toEqual(display.progress);
    expect(store.view?.interesting_points).toEqual(display.interesting_points);
    expect(
      api.mock.calls.filter(([, options]) => options.method === "POST"),
    ).toHaveLength(1);
  } finally {
    cleanup();
  }
});

it.each([
  undefined,
  "{",
  '{"generation_id":"generation"}',
  JSON.stringify({ ...controls, offered: true }),
])(
  "preserves an uncertain POST with invalid controls %s and accepts its retried receipt",
  async (header) => {
    const { api, store, cleanup } = setupStore();
    try {
      respond(api, display, JSON.stringify(controls));
      await store.load();
      respond(api, passage, header);
      await expect(
        store.send("CONTINUE", { operation_id: "same-operation" }),
      ).rejects.toThrow();
      const original = store.pending;
      expect(original?.operation_id).toBe("same-operation");
      expect(store.uncertain).toBe(true);
      respond(
        api,
        passage,
        JSON.stringify({ ...controls, revision: 2, delivery, offered: true }),
      );
      const result = await store.retry();
      expect(result.offered_delivery?.id).toBe("delivery");
      expect(api.mock.calls[1]?.[1].body).toEqual(original);
      expect(api.mock.calls[2]?.[1].body).toEqual(original);
      expect(api.mock.calls[2]?.[1].headers["Idempotency-Key"]).toBe(
        "same-operation",
      );
      expect(store.pending).toBeNull();
    } finally {
      cleanup();
    }
  },
);

it("supports legacy rollout and applies display pause, finish, and generation fences", async () => {
  const { api, store, cleanup } = setupStore();
  try {
    const { delivery, offered, ...legacyControls } = controls;
    const legacy = {
      ...legacyControls,
      active_delivery: null,
      offered_delivery: null,
      progress: null,
      silence_reason: null,
    };
    respond(api, legacy);
    expect(await store.load()).toEqual(legacy);
    respond(
      api,
      display,
      JSON.stringify({ ...controls, revision: 2, paused: true }),
    );
    await store.send("PAUSE");
    expect(store.view?.paused).toBe(true);
    respond(
      api,
      display,
      JSON.stringify({ ...controls, revision: 3, finished: true }),
    );
    await store.send("FINISH");
    expect(store.view?.finished).toBe(true);
    respond(
      api,
      display,
      JSON.stringify({ ...controls, generation_id: "replacement" }),
    );
    await expect(store.load()).rejects.toThrow("generation changed");
    expect(store.view?.generation_id).toBe("generation");
    expect(store.view?.finished).toBe(true);
  } finally {
    cleanup();
  }
});

it.each([null, "2026-11-25T12:01:30Z", "2026-11-25T13:01:30.123456+01:00"])(
  "accepts a nullable, timezone-qualified story deadline %s on both response paths",
  async (quiet_until) => {
    const { api, store, cleanup } = setupStore();
    try {
      respond(api, display, JSON.stringify({ ...controls, quiet_until }));
      expect((await store.load()).quiet_until).toBe(quiet_until);
      respond(api, { ...store.view, quiet_until });
      expect((await store.load()).quiet_until).toBe(quiet_until);
    } finally {
      cleanup();
    }
  },
);

it.each(["2026-11-25T12:01:30", "2026-02-30T12:00:00Z", "invalid", 1234])(
  "rejects an invalid story deadline %s on both response paths",
  async (quiet_until) => {
    const { api, store, cleanup } = setupStore();
    try {
      respond(api, display, JSON.stringify({ ...controls, quiet_until }));
      await expect(store.load()).rejects.toThrow(
        "Invalid walking response controls",
      );
      respond(api, {
        ...controls,
        quiet_until,
        active_delivery: null,
        offered_delivery: null,
      });
      await expect(store.load()).rejects.toThrow(
        "Invalid walking response controls",
      );
    } finally {
      cleanup();
    }
  },
);

it("reads current controls after a completed operation without a passage", async () => {
  const { api, store, cleanup } = setupStore();
  try {
    const quiet_until = "2026-11-25T12:01:30Z";
    respond(api, display, JSON.stringify(controls));
    await store.load();
    respond(api, { operation_id: "story", status: "completed", passage: null });
    respond(
      api,
      { ...display, silence_reason: "between_stories" },
      JSON.stringify({ ...controls, revision: 2, quiet_until }),
    );
    const result = await store.send("CONTINUE", { operation_id: "story" });
    expect(result.quiet_until).toBe(quiet_until);
    expect(store.pending).toBeNull();
    expect(
      api.mock.calls.map(([, options]) => options.method ?? "GET"),
    ).toEqual(["GET", "POST", "GET"]);
  } finally {
    cleanup();
  }
});
