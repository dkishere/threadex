import type { LiveItem, StructuredCommentType } from "./appTypes";

export type TimelineActivity = {
  id: string;
  item: LiveItem;
  groupType: "command" | "edit" | "search";
};

type TimelineItemEntry = {
  kind: "item";
  id: string;
  item: LiveItem;
};

type TimelineActionGroupEntry = {
  kind: "action_group";
  id: string;
  groupType: string;
  items: Array<{ id: string; item: LiveItem }>;
};

export type CommentaryActivityEntry = {
  kind: "comment_activity";
  id: string;
  item: Extract<LiveItem, { itemType: "agent_message" }>;
  activities: TimelineActivity[];
};

type TimelineEntry = {
  kind: string;
  id: string;
  [key: string]: unknown;
};

export function attachCommentaryActivities<T extends TimelineEntry>(entries: T[]) {
  const result: Array<T | CommentaryActivityEntry> = [];
  let activeComment: CommentaryActivityEntry | null = null;

  for (const entry of entries) {
    if (isStructuredCommentEntry(entry)) {
      activeComment = {
        kind: "comment_activity",
        id: `comment-activity:${entry.id}`,
        item: entry.item,
        activities: []
      };
      result.push(activeComment);
      continue;
    }

    if (activeComment && isAttachableActionGroup(entry)) {
      activeComment.activities.push(...entry.items.map(({ id, item }) => ({
        id,
        item,
        groupType: entry.groupType
      })));
      continue;
    }

    result.push(entry);
  }

  return result;
}

export function commentaryActivityCounts(activities: TimelineActivity[]) {
  const commandCount = activities.filter((activity) => activity.groupType === "command").length;
  const searchCount = activities.filter((activity) => activity.groupType === "search").length;
  const editActivities = activities.filter((activity) => activity.groupType === "edit");
  const changedPaths = new Set(
    editActivities.flatMap(({ item }) => item.itemType === "file_change"
      ? item.changes.map((change) => change.path).filter(Boolean)
      : [])
  );
  return {
    commandCount,
    editCount: changedPaths.size || editActivities.length,
    searchCount
  };
}

/**
 * Time a commentary message was sent: the stored event time when loaded from
 * history, else the client first-seen time for a live stream. Returns an ISO
 * string, or null for missing or unparsable values so callers can skip
 * rendering safely.
 *
 * Stored times come from DuckDB `TIMESTAMPTZ` casts such as
 * `2026-11-26 14:30:12.123+00`; JavaScript only parses that form with the
 * space intact and fails on the `T` form with a bare `+HH` offset.
 */
export function commentaryItemTimestamp(item: Pick<LiveItem, "sortCreated" | "receivedAt">): string | null {
  for (const candidate of [item.sortCreated, item.receivedAt]) {
    const parsed = parseStoredTimestamp(candidate);
    if (parsed !== null) return new Date(parsed).toISOString();
  }
  return null;
}

function parseStoredTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const withFullOffset = trimmed.replace(/([+-]\d{2})$/, "$1:00");
  for (const candidate of [trimmed, withFullOffset, withFullOffset.replace(" ", "T")]) {
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function commentaryTypeForActivities(
  type: StructuredCommentType,
  _activities: TimelineActivity[]
): StructuredCommentType {
  return type;
}

function isStructuredCommentEntry(entry: TimelineEntry): entry is TimelineItemEntry & TWithComment {
  if (entry.kind !== "item") return false;
  const item = (entry as TimelineItemEntry).item;
  return item.itemType === "agent_message" && Boolean(item.comment);
}

function isAttachableActionGroup(entry: TimelineEntry): entry is TimelineActionGroupEntry & {
  groupType: "command" | "edit" | "search";
} {
  if (entry.kind !== "action_group") return false;
  const group = entry as TimelineActionGroupEntry;
  return (group.groupType === "command" || group.groupType === "edit" || group.groupType === "search") && group.items.length > 0;
}

type TWithComment = {
  item: Extract<LiveItem, { itemType: "agent_message" }> & { comment: NonNullable<Extract<LiveItem, { itemType: "agent_message" }>["comment"]> };
};
