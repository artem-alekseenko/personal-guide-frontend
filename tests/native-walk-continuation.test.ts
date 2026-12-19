import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, reactive, ref, watch } from "vue";
import type { User } from "firebase/auth";
import type { WalkView, WalkRequest } from "../shared/types/nativeWalk";
import { useNativeWalkPosition } from "../app/composables/tour/useNativeWalkPosition";
import { useNativeWalk } from "../app/composables/tour/useNativeWalk";
import { useUserStore } from "../app/stores/userStore";
import { mount } from "./helpers/render";

const fixture = vi.hoisted(() => ({ gps: null as any }));
vi.mock("../app/stores/geolocationStore", () => ({
  useGeolocationStore: () => fixture.gps,
}));
let visible = "visible";
let visibilityChanged: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
  useUserStore().user = { uid: "owner" } as User;
  fixture.gps = reactive({
    coordinates: [0, 0],
    recordedAt: new Date().toISOString(),
    accuracy: 5,
    error: null,
    refresh: vi.fn(async () => {}),
  });
  visible = "visible";
  vi.stubGlobal("document", {
    get visibilityState() {
      return visible;
    },
    addEventListener: (_name: string, listener: () => void) => {
      visibilityChanged = listener;
    },
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("navigator", {
    locks: {
      request: vi.fn((_name, _options, callback) => callback({ name: "lock" })),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function flush() {
  for (let i = 0; i < 32; i++) await Promise.resolve();
  await nextTick();
}

function journey(
  holdContinue?: Promise<void>,
  simulated = false,
  waits: number[] = [],
) {
  let state: WalkView = {
    contract_version: 3,
    session_id: "session",
    generation_id: "generation",
    route_id: "route",
    route_revision: "revision",
    language: "en",
    revision: 0,
    control_revision: 0,
    scheduling_mode: "automatic",
    paused: false,
    started: false,
    elapsed_active_seconds: 0,
    remaining_seconds: 600,
    progress: null,
    context: {
      geographic_subject_ids: [],
      discussion_subject_id: null,
      eligible_claim_ids: [],
      delivered_claim_ids: [],
    },
    eligible_action: null,
    active_delivery: null,
    offered_delivery: null,
    research_gaps: [],
    finished: false,
    completion_reason: null,
    silence_reason: null,
  };
  const writes: WalkRequest[] = [];
  let next = 1;
  let available = 2;
  function wait(seconds: number) {
    state.quiet_until = new Date(Date.now() + seconds * 1000).toISOString();
    state.silence_reason = "between_stories";
    state.eligible_action = null;
  }
  const eligible = () => {
    state.eligible_action =
      state.scheduling_mode === "automatic" &&
      !state.quiet_until &&
      !state.paused &&
      state.progress?.reliable &&
      next <= available &&
      !state.active_delivery
        ? {
            id: `eligible-${next}`,
            operation_id: `activate-${next}`,
          }
        : null;
  };
  const api = vi.fn(async (path: string, options?: { body?: WalkRequest }) => {
    // Text-only fixture: no media is rendered, downloaded or played.
    if (path.endsWith("/audio")) return null;
    const request = options?.body;
    if (state.quiet_until && Date.parse(state.quiet_until) <= Date.now()) {
      state.quiet_until = null;
      state.silence_reason = null;
    }
    if (!request) return structuredClone(state);
    writes.push(structuredClone(request));
    if (request.action === "CONTINUE" && holdContinue) await holdContinue;
    state.offered_delivery = null;
    state.eligible_action = null;
    state.silence_reason = null;
    state.revision++;
    if (request.action === "START") state.started = true;
    if (request.action === "PAUSE") state.paused = true;
    if (request.action === "RESUME") state.paused = false;
    if (request.action === "REOPEN") {
      state.finished = false;
      state.continued_after_finish = true;
      state.paused = false;
    }
    if (request.action === "LOCATION_UPDATE") {
      state.position_mode = request.position_mode ?? "gps";
      state.progress = {
        ...request,
        point: request.point!,
        recorded_at: request.recorded_at!,
        reliable: request.accuracy_meters! <= 50,
        reason:
          request.accuracy_meters! <= 50 ? null : "inaccurate_observation",
        ambiguous: false,
        distance_meters: 0,
        furthest_meters: 0,
        completed: false,
      } as any;
      eligible();
    }
    if (request.action === "SET_MODE")
      state.scheduling_mode = request.scheduling_mode!;
    if (request.action === "ACKNOWLEDGE") {
      expect(request.delivery_id).toBe(state.active_delivery?.id);
      if (request.delivery_state === "completed") {
        state.context!.delivered_claim_ids.push(
          ...state.active_delivery!.claim_ids!,
        );
        state.active_delivery = null;
        const seconds = waits.shift();
        if (seconds) wait(seconds);
        eligible();
      } else if (request.delivery_state === "interrupted")
        state.active_delivery = null;
    }
    if (state.quiet_until) state.silence_reason = "between_stories";
    else if (["CONTINUE", "ACTIVATE"].includes(request.action)) {
      if (next <= available) {
        state.active_delivery = {
          id: `delivery-${next}`,
          kind: "story",
          subject_id: "place",
          text: `Passage ${next} with saved local history.`,
          claim_ids: [`claim-${next}`],
          source_ids: ["source"],
          unverified_claim_ids: [],
          evidence_status: "verified",
          state: "offered",
          created_at: new Date().toISOString(),
        };
        state.offered_delivery = state.active_delivery;
        next++;
      } else state.silence_reason = "no_unused_supported_evidence";
    }
    if (request.action === "FINISH") {
      state.finished = true;
      state.active_delivery = null;
    }
    return structuredClone(state);
  });
  vi.stubGlobal("useNuxtApp", () => ({ $apiFetch: api }));
  let walk!: ReturnType<typeof useNativeWalk>;
  let position: ReturnType<typeof useNativeWalkPosition> | undefined;
  const app = mount(
    defineComponent({
      setup() {
        if (simulated)
          position = useNativeWalkPosition(ref({ lat: 0, lng: 0 }));
        walk = useNativeWalk("tour", position?.source);
        if (position)
          watch(
            walk.view,
            (view) => {
              if (view) position!.initialize(view);
            },
            { immediate: true },
          );
        return () =>
          h("p", walk.view.value?.active_delivery?.text ?? "Loading");
      },
    }),
  );
  return {
    app,
    walk,
    writes,
    api,
    position,
    wait,
    state,
    addPassage: () => {
      available++;
    },
  };
}

it("Start displays text; automatic reading completion advances until silence, then GPS can resume it", async () => {
  const j = journey();
  try {
    await flush();
    expect(j.writes).toHaveLength(0);
    await j.walk.start();
    await flush();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 1");
    await vi.advanceTimersByTimeAsync(7999);
    expect(j.writes.filter((r) => r.action === "ACKNOWLEDGE")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    expect(j.writes.find((r) => r.action === "ACTIVATE")).toMatchObject({
      operation_id: "activate-2",
      eligible_action_id: "eligible-2",
    });
    await vi.advanceTimersByTimeAsync(8000);
    await flush();
    expect(j.walk.view.value?.active_delivery).toBeNull();
    const quietWrites = j.writes.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(j.writes).toHaveLength(quietWrites);
    j.addPassage();
    fixture.gps.coordinates = [0.001, 0];
    fixture.gps.recordedAt = new Date().toISOString();
    await flush();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 3");
    expect(
      j.writes.filter((r) => r.action === "LOCATION_UPDATE").at(-1)?.point,
    ).toEqual({ lng: 0.001, lat: 0 });
  } finally {
    j.app.unmount();
  }
});

it("manual mode waits for Next step and Finish cancels outstanding reading continuation", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.setMode(false);
    await j.walk.start();
    await flush();
    await vi.advanceTimersByTimeAsync(8000);
    await flush();
    expect(j.walk.view.value?.active_delivery).toBeNull();
    expect(j.writes.some((r) => r.action === "ACTIVATE")).toBe(false);
    await j.walk.nextStep();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    await j.walk.finish();
    const count = j.writes.length;
    await vi.advanceTimersByTimeAsync(30000);
    expect(j.writes).toHaveLength(count);
    expect(j.walk.view.value?.finished).toBe(true);
  } finally {
    j.app.unmount();
  }
});

it("hidden-page time and a changed account never complete a reading passage", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    await flush();
    visible = "hidden";
    visibilityChanged();
    await vi.advanceTimersByTimeAsync(20000);
    expect(j.writes.some((r) => r.action === "ACKNOWLEDGE")).toBe(false);
    visible = "visible";
    visibilityChanged();
    await vi.advanceTimersByTimeAsync(4000);
    useUserStore().user = { uid: "another-owner" } as User;
    await flush();
    await vi.advanceTimersByTimeAsync(20000);
    expect(j.writes.some((r) => r.action === "ACKNOWLEDGE")).toBe(false);
  } finally {
    j.app.unmount();
  }
});

it("uses the newest GPS fix received while starting without replacing the active passage", async () => {
  const pending = Promise.withResolvers<void>();
  const j = journey(pending.promise);
  try {
    await flush();
    const starting = j.walk.start();
    await flush();
    expect(j.writes.some((request) => request.action === "CONTINUE")).toBe(
      true,
    );
    expect(j.walk.view.value?.started).toBe(true);
    expect(j.walk.ready.value).toBe(true);
    fixture.gps.coordinates = [0.001, 0];
    fixture.gps.recordedAt = new Date(Date.now() + 1000).toISOString();
    await flush();
    fixture.gps.coordinates = [0.002, 0];
    fixture.gps.recordedAt = new Date(Date.now() + 2000).toISOString();
    pending.resolve();
    await starting;
    await flush();
    const locations = j.writes.filter((r) => r.action === "LOCATION_UPDATE");
    expect(locations).toHaveLength(2);
    expect(locations.at(-1)?.point).toEqual({ lng: 0.002, lat: 0 });
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 1");
    expect(j.writes.some((r) => r.action === "ACKNOWLEDGE")).toBe(false);
  } finally {
    j.app.unmount();
  }
});

it("accepts Finish while the first passage is pending and leaves narration silent", async () => {
  const pending = Promise.withResolvers<void>();
  const j = journey(pending.promise);
  try {
    await flush();
    const starting = j.walk.start();
    await flush();
    expect(j.walk.view.value?.started).toBe(true);
    expect(j.walk.ready.value).toBe(true);
    const ending = j.walk.finish();
    await flush();
    expect(j.writes.at(-1)?.action).toBe("CONTINUE");
    pending.resolve();
    await Promise.all([starting, ending]);
    expect(j.writes.at(-1)?.action).toBe("FINISH");
    expect(j.walk.view.value?.finished).toBe(true);
    expect(j.api.mock.calls.some(([path]) => path.endsWith("/audio"))).toBe(
      false,
    );
  } finally {
    pending.resolve();
    j.app.unmount();
  }
});

it("unchecking automatic guidance during a passage prevents its next automatic activation", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    await flush();
    await vi.advanceTimersByTimeAsync(4000);
    await j.walk.setMode(false);
    await vi.advanceTimersByTimeAsync(4000);
    await flush();
    expect(j.walk.view.value?.active_delivery).toBeNull();
    expect(j.writes.some((r) => r.action === "ACTIVATE")).toBe(false);
    await j.walk.nextStep();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
  } finally {
    j.app.unmount();
  }
});

it("Next step retries an inaccurate location and explains why no passage can start", async () => {
  fixture.gps.accuracy = 106;
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    await j.walk.nextStep();
    expect(fixture.gps.refresh).toHaveBeenCalledTimes(2);
    expect(j.walk.stepStatus.value).toBe("location_inaccurate");
    expect(j.writes.some((r) => r.action === "CONTINUE")).toBe(false);
    fixture.gps.refresh.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 1000);
      fixture.gps.accuracy = 5;
      fixture.gps.recordedAt = new Date().toISOString();
    });
    await j.walk.nextStep();
    await flush();
    expect(j.walk.stepStatus.value).toBeNull();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 1");
  } finally {
    j.app.unmount();
  }
});

it("Next step explains backend silence when the nearby stories are exhausted", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.setMode(false);
    await j.walk.start();
    await j.walk.nextStep();
    await j.walk.nextStep();
    expect(j.walk.view.value?.active_delivery).toBeNull();
    expect(j.walk.stepStatus.value).toBe("no_story");
    expect(j.writes.filter((r) => r.action === "CONTINUE")).toHaveLength(3);
  } finally {
    j.app.unmount();
  }
});

it("waits through both passage-preparation conflicts and retries the same operation", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.setMode(false);
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const attempts: WalkRequest[] = [];
    j.api.mockImplementation(async (path, options) => {
      const body = options?.body;
      if (body?.action === "CONTINUE") {
        attempts.push(structuredClone(body));
        if (attempts.length < 3)
          throw {
            statusCode: 409,
            data: {
              data: {
                detail:
                  attempts.length === 1
                    ? "A guide passage is already being prepared"
                    : "This guide passage is still being prepared",
              },
            },
          };
      }
      return original(path, options);
    });
    const step = j.walk.nextStep();
    void step.catch(() => {});
    await flush();
    expect(j.walk.ready.value).toBe(false);
    expect(j.walk.failed.value).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    await step;
    expect(attempts).toHaveLength(3);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts[2]).toEqual(attempts[0]);
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    expect(j.walk.ready.value).toBe(true);
  } finally {
    j.app.unmount();
  }
});

it("defers location updates until the original pending operation gets a result", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.setMode(false);
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const writes: WalkRequest[] = [];
    let passages = 0;
    j.api.mockImplementation(async (path, options) => {
      const body = options?.body;
      if (body) writes.push(structuredClone(body));
      if (body?.action === "CONTINUE" && ++passages < 3) {
        throw {
          statusCode: 409,
          data: {
            data: {
              code:
                passages === 1 ? "walk_research_pending" : "walk_story_pending",
            },
          },
        };
      }
      return original(path, options);
    });
    const step = j.walk.nextStep();
    await flush();
    expect(j.walk.passageStatus.value).toBe("researching");
    await vi.advanceTimersByTimeAsync(1000);
    fixture.gps.recordedAt = new Date().toISOString();
    await vi.advanceTimersByTimeAsync(1000);
    expect(j.walk.passageStatus.value).toBe("preparing");
    await vi.advanceTimersByTimeAsync(4000);
    await step;
    const requests = writes.filter((body) => body.action === "CONTINUE");
    expect(requests).toHaveLength(3);
    expect(requests).toEqual([requests[0], requests[0], requests[0]]);
    const first = writes.indexOf(requests[0]!);
    const last = writes.indexOf(requests[2]!);
    expect(writes.slice(first, last + 1)).toEqual(requests);
    await flush();
    expect(writes.slice(last + 1).map(({ action }) => action)).toContain(
      "LOCATION_UPDATE",
    );
    expect(j.walk.passageStatus.value).toBeNull();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
  } finally {
    j.app.unmount();
  }
});

it("shows preparation while automatic activation retries an unchanged body twice", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const attempts: WalkRequest[] = [];
    j.api.mockImplementation(async (path, options) => {
      const request = options?.body;
      if (request?.action === "ACTIVATE") {
        attempts.push(structuredClone(request));
        if (attempts.length <= 2)
          throw {
            statusCode: 409,
            data: { data: { code: "walk_story_pending" } },
          };
      }
      return original(path, options);
    });
    const completed = j.walk.readCompleted();
    await flush();
    expect(j.walk.passageStatus.value).toBe("preparing");
    expect(j.walk.failed.value).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    await completed;
    expect(attempts).toEqual([attempts[0], attempts[0], attempts[0]]);
    expect(attempts[0]).toMatchObject({
      operation_id: "activate-2",
      eligible_action_id: "eligible-2",
    });
    expect(j.walk.passageStatus.value).toBeNull();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
  } finally {
    j.app.unmount();
  }
});

it("waits for a new observation when the backend requests a location refresh", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const attempts = vi.fn();
    j.api.mockImplementation(async (path, options) => {
      if (options?.body?.action === "CONTINUE") {
        attempts();
        if (attempts.mock.calls.length === 1)
          throw {
            statusCode: 409,
            data: { data: { code: "walk_location_refresh_required" } },
          };
      }
      return original(path, options);
    });
    await j.walk.nextStep();
    expect(fixture.gps.refresh).toHaveBeenCalledOnce();
    expect(attempts).toHaveBeenCalledOnce();
    expect(j.walk.stepStatus.value).toBe("location_unconfirmed");
  } finally {
    j.app.unmount();
  }
});

it("does not replay a pending passage after pausing", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const attempts = vi.fn();
    j.api.mockImplementation(async (path, options) => {
      if (options?.body?.action === "CONTINUE") {
        attempts();
        throw {
          statusCode: 409,
          data: { code: "walk_story_pending" },
        };
      }
      return original(path, options);
    });
    const stepping = j.walk.nextStep();
    await flush();
    expect(j.walk.passageStatus.value).toBe("preparing");
    await j.walk.pause();
    await stepping;
    expect(attempts).toHaveBeenCalledOnce();
    expect(j.walk.view.value?.active_delivery).toBeNull();
    expect(j.walk.passageStatus.value).toBeNull();
  } finally {
    j.app.unmount();
  }
});

it("surfaces a generation mismatch instead of retrying it as pending", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const conflict = {
      statusCode: 409,
      data: {
        data: {
          code: "conflict",
          detail: "The walking generation changed; refresh before continuing",
        },
      },
    };
    j.api.mockImplementation((path, options) =>
      options?.body?.action === "CONTINUE"
        ? Promise.reject(conflict)
        : original(path, options),
    );
    await expect(j.walk.nextStep()).rejects.toEqual(conflict);
    expect(j.walk.failed.value).toBe(true);
    expect(j.walk.generationChanged.value).toBe(true);
  } finally {
    j.app.unmount();
  }
});

it("backs off to twenty seconds and sends only the original POST while work is pending", async () => {
  const j = journey();
  try {
    await flush();
    await j.walk.setMode(false);
    await j.walk.start();
    const original = j.api.getMockImplementation()!;
    const retryDelays = [2000, 4000, 8000, 16000, 20000, 20000];
    const attempts: WalkRequest[] = [];
    const duringPending: string[] = [];
    j.api.mockImplementation(async (path, options) => {
      const body = options?.body;
      if (attempts.length > 0 && attempts.length <= retryDelays.length)
        duringPending.push(body?.action ?? `GET ${path}`);
      if (body?.action === "CONTINUE") {
        attempts.push(structuredClone(body));
        if (attempts.length <= retryDelays.length)
          throw { statusCode: 409, data: { code: "walk_story_pending" } };
      }
      return original(path, options);
    });
    const step = j.walk.nextStep();
    await flush();
    for (const [index, delay] of retryDelays.entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(attempts).toHaveLength(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toHaveLength(index + 2);
    }
    await step;
    expect(duringPending).toEqual(retryDelays.map(() => "CONTINUE"));
    expect(attempts).toEqual(attempts.map(() => attempts[0]));
    expect(fixture.gps.refresh).not.toHaveBeenCalled();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    expect(j.walk.ready.value).toBe(true);
  } finally {
    j.app.unmount();
  }
});

it("simulation drives Start, map movement and Next without device GPS; returning to GPS restores the device source", async () => {
  fixture.gps.coordinates = null;
  fixture.gps.recordedAt = null;
  fixture.gps.error = "Location denied";
  const j = journey(undefined, true);
  try {
    await flush();
    const position = j.position!;
    position.isManualMode.value = true;
    await j.walk.start();
    await flush();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 1");
    expect(j.writes.find((r) => r.action === "LOCATION_UPDATE")).toMatchObject({
      position_mode: "simulation",
      point: { lat: 0, lng: 0 },
    });
    vi.setSystemTime(Date.now() + 1000);
    position.move({ lat: 0, lng: 0.008 });
    await flush();
    expect(
      j.writes.filter((r) => r.action === "LOCATION_UPDATE").at(-1),
    ).toMatchObject({
      position_mode: "simulation",
      point: { lat: 0, lng: 0.008 },
    });
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 1");
    expect(fixture.gps.coordinates).toBeNull();
    expect(fixture.gps.refresh).not.toHaveBeenCalled();
    // Reading a long passage must not expire the explicitly selected position.
    vi.setSystemTime(Date.now() + 90000);
    await j.walk.nextStep();
    await flush();
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    expect(j.walk.stepStatus.value).toBeNull();
    fixture.gps.coordinates = [0.001, 0];
    fixture.gps.recordedAt = new Date().toISOString();
    fixture.gps.error = null;
    position.isManualMode.value = false;
    await flush();
    expect(
      j.writes.filter((r) => r.action === "LOCATION_UPDATE").at(-1),
    ).toMatchObject({
      position_mode: "gps",
      point: { lat: 0, lng: 0.001 },
    });
  } finally {
    j.app.unmount();
  }
});

it("Continue walk reopens the finished session and requests the next passage without clearing memory", async () => {
  const j = journey(undefined, true);
  try {
    await flush();
    j.position!.isManualMode.value = true;
    await j.walk.start();
    await flush();
    await vi.advanceTimersByTimeAsync(8000);
    await flush();
    await j.walk.finish();
    expect(j.walk.view.value?.finished).toBe(true);
    const heard = [...j.walk.view.value!.context!.delivered_claim_ids];
    expect(heard).toEqual(["claim-1"]);
    j.addPassage();
    await j.walk.reopen();
    await flush();
    expect(j.walk.view.value?.finished).toBe(false);
    expect(j.walk.view.value?.context?.delivered_claim_ids).toEqual(heard);
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 3");
    expect(
      j.writes
        .slice(j.writes.findIndex((r) => r.action === "REOPEN"))
        .map((r) => r.action),
    ).toEqual(["REOPEN", "LOCATION_UPDATE", "CONTINUE"]);
    await j.walk.finish();
    expect(j.walk.view.value?.finished).toBe(true);
  } finally {
    j.app.unmount();
  }
});

it("retrying a lost reopen response keeps its operation ID and completes continuation", async () => {
  const j = journey(undefined, true);
  try {
    await flush();
    j.position!.isManualMode.value = true;
    await j.walk.start();
    await flush();
    await j.walk.finish();
    const original = j.api.getMockImplementation()!;
    let lost = false;
    j.api.mockImplementation(async (path, options) => {
      const response = await original(path, options);
      if (options?.body?.action === "REOPEN" && !lost) {
        lost = true;
        throw new Error("Response lost after commit");
      }
      return response;
    });
    await expect(j.walk.reopen()).rejects.toThrow("Response lost");
    expect(j.walk.uncertain.value).toBe(true);
    await j.walk.retry();
    await flush();
    const reopenings = j.writes.filter((r) => r.action === "REOPEN");
    expect(reopenings).toHaveLength(2);
    expect(reopenings[0]).toEqual(reopenings[1]);
    expect(j.walk.view.value?.finished).toBe(false);
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    expect(j.walk.uncertain.value).toBe(false);
  } finally {
    j.app.unmount();
  }
});

it("background refresh and simulated position updates keep controls ready, while an explicit Next step blocks duplicates", async () => {
  const j = journey(undefined, true);
  try {
    await flush();
    j.position!.isManualMode.value = true;
    await j.walk.setMode(false);
    await j.walk.start();
    await flush();
    const original = j.api.getMockImplementation()!;
    const poll = Promise.withResolvers<void>();
    j.api.mockImplementation(async (path, options) => {
      if (!options?.body && path.endsWith("/tour")) await poll.promise;
      return original(path, options);
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(j.walk.busy.value).toBe(true);
    expect(j.walk.ready.value).toBe(true);
    poll.resolve();
    await flush();
    const movement = Promise.withResolvers<void>();
    const next = Promise.withResolvers<void>();
    j.api.mockImplementation(async (path, options) => {
      if (options?.body?.action === "LOCATION_UPDATE") await movement.promise;
      if (options?.body?.action === "CONTINUE") await next.promise;
      return original(path, options);
    });
    j.position!.move({ lat: 0, lng: 0.008 });
    await flush();
    expect(j.walk.busy.value).toBe(true);
    expect(j.walk.ready.value).toBe(true);
    const stepping = j.walk.nextStep();
    await flush();
    expect(j.walk.ready.value).toBe(false);
    movement.resolve();
    next.resolve();
    await stepping;
    await flush();
    expect(j.walk.ready.value).toBe(true);
  } finally {
    j.app.unmount();
  }
});

it("missing local research has different feedback from stories already heard and clears after moving", async () => {
  const j = journey(undefined, true);
  try {
    await flush();
    j.position!.isManualMode.value = true;
    await j.walk.setMode(false);
    await j.walk.start();
    await j.walk.nextStep();
    const original = j.api.getMockImplementation()!;
    j.api.mockImplementation(async (path, options) => {
      const response = await original(path, options);
      if (options?.body?.action === "CONTINUE")
        response!.silence_reason = "no_local_evidence";
      return response;
    });
    await j.walk.nextStep();
    expect(j.walk.stepStatus.value).toBe("no_local_research");
    vi.setSystemTime(Date.now() + 1000);
    j.position!.move({ lat: 0, lng: 0.008 });
    await flush();
    expect(j.walk.stepStatus.value).toBeNull();
  } finally {
    j.app.unmount();
  }
});

function renewGps() {
  fixture.gps.recordedAt = new Date().toISOString();
}

it.each(["gps", "simulation"])(
  "renews a stationary %s position once per wait, even when the poll at expiry clears the deadline",
  async (mode) => {
    fixture.gps.refresh.mockImplementation(renewGps);
    const j = journey(undefined, mode === "simulation", [90, 10]);
    try {
      await flush();
      if (j.position) j.position.isManualMode.value = true;
      j.addPassage();
      await j.walk.start();
      await j.walk.readCompleted();
      await vi.advanceTimersByTimeAsync(89000);
      if (mode === "gps") {
        fixture.gps.coordinates = [0.00001, 0];
        renewGps();
        await flush();
      }
      await j.walk.nextStep();
      expect(j.walk.stepStatus.value).toBeNull();
      expect(j.walk.lastText.value).toContain("Passage 1");
      expect(j.walk.quietSeconds.value).toBe(1);
      expect(j.writes.some((r) => r.action === "ACTIVATE")).toBe(false);
      const count = j.writes.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(j.writes.slice(count).map((r) => r.action)).toEqual([
        "LOCATION_UPDATE",
        "ACTIVATE",
      ]);
      expect(j.writes[count]).toMatchObject({
        recorded_at: new Date().toISOString(),
        position_mode: mode,
        point: { lat: 0, lng: mode === "gps" ? 0.00001 : 0 },
      });
      expect(j.writes.at(-1)).toMatchObject({
        operation_id: "activate-2",
        eligible_action_id: "eligible-2",
      });
      expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
      await j.walk.readCompleted();
      expect(j.walk.quietSeconds.value).toBe(10);
      await vi.advanceTimersByTimeAsync(10000);
      expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 3");
      expect(j.writes.filter((r) => r.action === "ACTIVATE")).toHaveLength(2);
      expect(fixture.gps.refresh).toHaveBeenCalledTimes(mode === "gps" ? 2 : 0);
    } finally {
      j.app.unmount();
    }
  },
);

it("restores a superseding wait from an active session read and coalesces a GPS fix at expiry", async () => {
  const j = journey(undefined, false, [15]);
  try {
    await flush();
    await j.walk.start();
    await j.walk.readCompleted();
    j.wait(25);
    await vi.advanceTimersByTimeAsync(10000);
    expect(j.walk.quietSeconds.value).toBe(15);
    const count = j.writes.length;
    setTimeout(renewGps, 15000);
    await vi.advanceTimersByTimeAsync(15000);
    expect(fixture.gps.refresh).not.toHaveBeenCalled();
    expect(j.writes.slice(count).map((r) => r.action)).toEqual([
      "LOCATION_UPDATE",
      "ACTIVATE",
    ]);
  } finally {
    j.app.unmount();
  }
});

it("lets the server release a wait on arrival and cancels the original wake-up", async () => {
  const j = journey(undefined, false, [7]);
  try {
    await flush();
    await j.walk.start();
    await j.walk.readCompleted();
    await vi.advanceTimersByTimeAsync(2000);
    fixture.gps.accuracy = 120;
    renewGps();
    await flush();
    expect(j.walk.quietSeconds.value).toBe(5);
    j.state.quiet_until = null;
    fixture.gps.accuracy = 5;
    fixture.gps.coordinates = [0.002, 0];
    await flush();
    expect(j.walk.quietSeconds.value).toBe(0);
    expect(j.walk.view.value?.active_delivery?.text).toContain("Passage 2");
    await vi.advanceTimersByTimeAsync(5000);
    expect(fixture.gps.refresh).not.toHaveBeenCalled();
    expect(j.writes.filter((r) => r.action === "ACTIVATE")).toHaveLength(1);
  } finally {
    j.app.unmount();
  }
});

it.each(["manual", "pause", "finish", "owner", "lock", "unmount"])(
  "does not resume a suggested wait after %s",
  async (reason) => {
    const j = journey(undefined, false, [5]);
    try {
      await flush();
      await j.walk.start();
      await j.walk.readCompleted();
      expect(j.walk.quietSeconds.value).toBe(5);
      if (reason === "manual") await j.walk.setMode(false);
      if (reason === "pause") await j.walk.pause();
      if (reason === "finish") await j.walk.finish();
      if (reason === "owner") useUserStore().user = { uid: "other" } as User;
      if (reason === "lock") j.walk.canControl.value = false;
      if (reason === "unmount") j.app.unmount();
      await flush();
      if (reason === "manual") expect(j.walk.quietSeconds.value).toBe(5);
      const count = j.writes.length;
      await vi.advanceTimersByTimeAsync(6000);
      expect(fixture.gps.refresh).not.toHaveBeenCalled();
      expect(j.writes).toHaveLength(count);
      if (reason === "manual") expect(j.walk.quietSeconds.value).toBe(0);
    } finally {
      if (reason !== "unmount") j.app.unmount();
    }
  },
);

it("shows location feedback without reusing the old fix or repeatedly waking", async () => {
  const j = journey(undefined, false, [5]);
  try {
    await flush();
    await j.walk.start();
    await j.walk.readCompleted();
    const count = j.writes.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(fixture.gps.refresh).toHaveBeenCalledOnce();
    expect(j.writes).toHaveLength(count);
    expect(j.walk.stepStatus.value).toBe("location_unconfirmed");
  } finally {
    j.app.unmount();
  }
});

it("keeps a recovered wait silent until an explicit gesture", async () => {
  const j = journey();
  try {
    await flush();
    j.state.started = true;
    j.wait(15);
    await vi.advanceTimersByTimeAsync(10000);
    expect(j.walk.quietSeconds.value).toBe(5);
    await vi.advanceTimersByTimeAsync(5000);
    expect(j.walk.quietSeconds.value).toBe(0);
    expect(fixture.gps.refresh).not.toHaveBeenCalled();
    expect(j.writes.some((r) => r.action === "ACTIVATE")).toBe(false);
  } finally {
    j.app.unmount();
  }
});

it("does not start the suggested wait for an interrupted paragraph", async () => {
  const j = journey(undefined, false, [5]);
  try {
    await flush();
    await j.walk.start();
    await j.walk.interrupt();
    await vi.advanceTimersByTimeAsync(10000);
    expect(j.walk.quietSeconds.value).toBe(0);
    expect(j.walk.view.value?.context?.delivered_claim_ids).toEqual([]);
    expect(fixture.gps.refresh).not.toHaveBeenCalled();
    expect(j.writes.at(-1)?.delivery_state).toBe("interrupted");
  } finally {
    j.app.unmount();
  }
});

it("discards an in-flight GPS wake after a switch to simulation", async () => {
  const pending = Promise.withResolvers<void>();
  fixture.gps.refresh.mockImplementation(async () => {
    await pending.promise;
    renewGps();
  });
  const j = journey(undefined, true, [5]);
  try {
    await flush();
    await j.walk.start();
    await j.walk.readCompleted();
    const count = j.writes.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fixture.gps.refresh).toHaveBeenCalledOnce();
    j.position!.isManualMode.value = true;
    await flush();
    pending.resolve();
    await flush();
    expect(
      j.writes
        .slice(count)
        .filter((r) => r.action === "LOCATION_UPDATE")
        .map((r) => r.position_mode),
    ).toEqual(["simulation"]);
    expect(j.writes.filter((r) => r.action === "ACTIVATE")).toHaveLength(1);
  } finally {
    pending.resolve();
    j.app.unmount();
  }
});
