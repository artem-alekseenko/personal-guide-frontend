export function isWalkPassagePendingCode(code: unknown) {
  return (
    code === "walk_story_pending" ||
    code === "walk_research_pending" ||
    code === "walk_location_refresh_required"
  );
}
