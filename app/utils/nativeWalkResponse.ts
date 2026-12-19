import type {
  WalkControls,
  WalkDisplayResponse,
  WalkPoint,
  WalkView,
} from "#shared/types/nativeWalk";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function revision(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validDeadline(value: unknown): boolean {
  if (value == null) return true;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    !Number.isFinite(Date.parse(value))
  )
    return false;
  // Date.parse normalizes impossible dates such as February 30.
  const date = value.slice(0, 10);
  return new Date(date).toISOString().startsWith(date);
}

function point(value: unknown): value is WalkPoint {
  return (
    record(value) &&
    typeof value.lat === "number" &&
    Math.abs(value.lat) <= 90 &&
    typeof value.lng === "number" &&
    Math.abs(value.lng) <= 180
  );
}

function displayBody(value: unknown): value is WalkDisplayResponse {
  if (!record(value)) return false;
  const { text, progress, silence_reason, interesting_points } = value;
  return (
    (text === null || typeof text === "string") &&
    (silence_reason === null || typeof silence_reason === "string") &&
    (progress === null ||
      (record(progress) &&
        typeof progress.recorded_at === "string" &&
        point(progress.point) &&
        typeof progress.reliable === "boolean" &&
        typeof progress.ambiguous === "boolean" &&
        (progress.reason === null || typeof progress.reason === "string"))) &&
    Array.isArray(interesting_points) &&
    interesting_points.every(
      (place) =>
        record(place) &&
        identifier(place.id) &&
        typeof place.name === "string" &&
        point(place.point),
    )
  );
}

function validControls(value: unknown): value is WalkControls {
  if (!record(value)) return false;
  const { eligible_action: eligible, delivery, offered } = value;
  return (
    value.contract_version === 3 &&
    identifier(value.generation_id) &&
    identifier(value.route_revision) &&
    identifier(value.language) &&
    revision(value.revision) &&
    revision(value.control_revision) &&
    (value.scheduling_mode === "automatic" ||
      value.scheduling_mode === "manual") &&
    (value.position_mode === "gps" || value.position_mode === "simulation") &&
    typeof value.paused === "boolean" &&
    typeof value.started === "boolean" &&
    typeof value.finished === "boolean" &&
    validDeadline(value.quiet_until) &&
    (eligible === null ||
      (record(eligible) &&
        identifier(eligible.id) &&
        identifier(eligible.operation_id))) &&
    typeof offered === "boolean" &&
    (delivery === null
      ? !offered
      : record(delivery) &&
        identifier(delivery.id) &&
        (delivery.state === "offered" || delivery.state === "started") &&
        (delivery.evidence_status === "verified" ||
          delivery.evidence_status === "unverified" ||
          delivery.evidence_status === "not_applicable"))
  );
}

function readControls(header: string | null): WalkControls {
  let value: unknown;
  try {
    value = header === null ? null : JSON.parse(header);
  } catch {
    throw new Error("Invalid walking response controls");
  }
  if (!validControls(value))
    throw new Error("Invalid walking response controls");
  return value;
}

function legacyView(value: unknown): value is WalkView {
  return record(value) && identifier(value.generation_id);
}

export function decodeNativeWalkResponse(
  body: unknown,
  header: string | null,
): WalkView {
  if (legacyView(body)) {
    if (!validDeadline(body.quiet_until))
      throw new Error("Invalid walking response controls");
    return body;
  }
  if (!displayBody(body)) throw new Error("Invalid walking display response");

  const { delivery, offered, ...controls } = readControls(header);
  const { text, progress, silence_reason, interesting_points } = body;
  if ((text === null) !== (delivery === null))
    throw new Error("Walking response delivery and text do not match");
  const active = delivery && text !== null ? { ...delivery, text } : null;
  return {
    ...controls,
    progress,
    silence_reason,
    interesting_points,
    active_delivery: active,
    offered_delivery: offered ? active : null,
  };
}
