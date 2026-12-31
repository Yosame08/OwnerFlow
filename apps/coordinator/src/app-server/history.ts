import {
  isPinnedTimelineItem,
  timelineHistoryItems,
  TIMELINE_PAGE_SIZE,
  visibleConversationTimeline,
  type ConversationTimelinePage,
  type TimelineItem,
} from "@ownerflow/shared";
import type { AppServerTransport } from "../coordinator";
import {
  getArray,
  getNumber,
  getRecord,
  getString,
  type JsonRecord,
} from "../support/json";
import { AppServerRequestError, isUnmaterializedThreadHistory } from "./client";

const TURNS_PER_PAGE = 8;

type SortDirection = "asc" | "desc";

interface TurnCursor {
  threadId: string;
  sortDirection: SortDirection;
  value: string;
  page?: number;
  skipAnchor?: boolean;
}

export class TimelineHistoryCursorError extends Error {
  constructor() {
    super("Conversation history cursor is no longer available");
    this.name = "TimelineHistoryCursorError";
  }
}

function encodeCursor(cursor: TurnCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(encoded: string, threadId: string): TurnCursor {
  let cursor: JsonRecord | undefined;
  try {
    cursor = getRecord(
      JSON.parse(Buffer.from(encoded, "base64url").toString()),
    );
  } catch {
    throw new TimelineHistoryCursorError();
  }
  const sortDirection = cursor?.sortDirection;
  const value = getString(cursor?.value);
  if (
    cursor?.threadId !== threadId ||
    (sortDirection !== "asc" && sortDirection !== "desc") ||
    !value
  ) {
    throw new TimelineHistoryCursorError();
  }
  return {
    threadId,
    sortDirection,
    value,
    page: typeof cursor.page === "number" ? cursor.page : undefined,
    skipAnchor: cursor.skipAnchor === true,
  };
}

function reverse(sortDirection: SortDirection): SortDirection {
  return sortDirection === "desc" ? "asc" : "desc";
}

async function listTurns(
  transport: AppServerTransport,
  params: {
    threadId: string;
    sortDirection: SortDirection;
    limit: number;
    cursor?: string;
    itemsView: "full" | "notLoaded";
  },
): Promise<{
  turns: JsonRecord[];
  nextCursor: string | undefined;
  backwardsCursor: string | undefined;
}> {
  let result: JsonRecord | undefined;
  try {
    result = getRecord(await transport.request("thread/turns/list", params));
  } catch (error) {
    if (
      !params.cursor &&
      isUnmaterializedThreadHistory(error, params.threadId)
    ) {
      return { turns: [], nextCursor: undefined, backwardsCursor: undefined };
    }
    if (
      params.cursor &&
      error instanceof AppServerRequestError &&
      error.info.appServerCode === -32600 &&
      error.message.startsWith("invalid cursor:")
    ) {
      throw new TimelineHistoryCursorError();
    }
    throw error;
  }
  const turns = getArray(result?.data)?.map(getRecord);
  const nextCursor = getString(result?.nextCursor);
  const backwardsCursor = getString(result?.backwardsCursor);
  if (
    !turns ||
    turns.length > params.limit ||
    !turns.every(
      (turn): turn is JsonRecord =>
        Boolean(getString(turn?.id)) &&
        getArray(turn?.items) !== undefined &&
        turn?.itemsView === params.itemsView,
    ) ||
    (result?.nextCursor !== null && !nextCursor) ||
    (result?.backwardsCursor !== null && !backwardsCursor)
  ) {
    throw new Error("Invalid thread/turns/list response");
  }
  return { turns, nextCursor, backwardsCursor };
}

function itemKey(item: TimelineItem): string {
  return item.kind === "message"
    ? (item.clientUserMessageId ?? item.id)
    : item.id;
}

function preserveHistoryTimestamps(turn: JsonRecord): JsonRecord {
  return {
    ...turn,
    items: getArray(turn.items)?.map((rawItem) => {
      const item = getRecord(rawItem);
      if (
        !item ||
        (item.type !== "userMessage" && item.type !== "agentMessage") ||
        typeof item.timestamp === "string" ||
        typeof item.createdAt === "string"
      ) {
        return rawItem;
      }
      const startedAt = getNumber(item.startedAtMs);
      const completedAt = getNumber(item.completedAtMs);
      const milliseconds =
        item.type === "agentMessage" ? (completedAt ?? startedAt) : startedAt;
      if (milliseconds === undefined) return rawItem;
      const timestamp = new Date(milliseconds);
      return Number.isFinite(timestamp.getTime())
        ? { ...item, timestamp: timestamp.toISOString() }
        : rawItem;
    }),
  };
}

export function mergeHistoryWithLiveItems(
  storedItems: readonly TimelineItem[],
  liveItems: readonly TimelineItem[],
  latestPage: boolean,
): TimelineItem[] {
  const liveByKey = new Map(liveItems.map((item) => [itemKey(item), item]));
  const liveById = new Map(liveItems.map((item) => [item.id, item]));
  const items = new Map<string, TimelineItem>();
  for (const item of storedItems) {
    const liveItem = liveById.get(item.id) ?? liveByKey.get(itemKey(item));
    items.set(
      itemKey(liveItem ?? item),
      liveItem?.kind === "activity" && item.kind === "activity"
        ? { ...item, ...liveItem, detail: liveItem.detail || item.detail }
        : liveItem?.kind === "message" && item.kind === "message"
          ? { ...liveItem, timestamp: liveItem.timestamp ?? item.timestamp }
          : (liveItem ?? item),
    );
  }
  const output: TimelineItem[] = [];
  const liveBefore = new Map<string, TimelineItem[]>();
  let unmatched: TimelineItem[] = [];
  if (latestPage) {
    const uniqueLiveItems = [...liveByKey.values()];
    const overlap = uniqueLiveItems.findIndex((item) =>
      items.has(itemKey(item)),
    );
    const tailStart =
      overlap >= 0
        ? overlap
        : Math.max(uniqueLiveItems.length - TIMELINE_PAGE_SIZE, 0);
    for (const item of uniqueLiveItems.slice(tailStart)) {
      const key = itemKey(item);
      if (items.has(key)) {
        liveBefore.set(key, unmatched);
        unmatched = [];
      } else {
        unmatched.push(item);
      }
    }
  }
  for (const [key, item] of items) {
    for (const liveItem of liveBefore.get(key) ?? []) output.push(liveItem);
    output.push(item);
  }
  for (const liveItem of unmatched) output.push(liveItem);
  const lastLiveItem = liveItems.at(-1);
  return timelineHistoryItems(
    visibleConversationTimeline(
      output,
      latestPage && !(lastLiveItem && isPinnedTimelineItem(lastLiveItem)),
    ),
  );
}

export async function readHistoryPage(input: {
  transport: AppServerTransport;
  threadId: string;
  page: number;
  cursor?: string;
}): Promise<{
  page: Omit<ConversationTimelinePage, "revision" | "items">;
  turns: JsonRecord[];
  detailCursor?: string;
}> {
  const { threadId, transport, page } = input;
  const cursor = input.cursor
    ? decodeCursor(input.cursor, threadId)
    : undefined;
  if (cursor ? cursor.page !== page || page === 0 : page !== 0) {
    throw new TimelineHistoryCursorError();
  }
  const sortDirection = cursor?.sortDirection ?? "desc";
  const skipAnchor = cursor?.skipAnchor === true;
  const { turns, nextCursor, backwardsCursor } = await listTurns(transport, {
    threadId,
    sortDirection,
    limit: TURNS_PER_PAGE + Number(skipAnchor),
    cursor: cursor?.value,
    itemsView: "full",
  });
  const selectedTurns = skipAnchor ? turns.slice(1) : turns;
  if (cursor && selectedTurns.length === 0) {
    throw new TimelineHistoryCursorError();
  }
  if (sortDirection === "desc") selectedTurns.reverse();
  const olderCursor = sortDirection === "desc" ? nextCursor : backwardsCursor;
  const newerCursor = sortDirection === "asc" ? nextCursor : backwardsCursor;
  const hasOlder = olderCursor !== undefined;
  const navigationCursor = (
    value: string,
    direction: SortDirection,
    page: number,
  ) =>
    encodeCursor({
      threadId,
      value,
      sortDirection: direction,
      page,
      skipAnchor: direction !== sortDirection && !skipAnchor,
    });
  return {
    page: {
      page,
      pageCount: page + 1 + Number(hasOlder),
      hasOlder,
      olderCursor: olderCursor
        ? navigationCursor(olderCursor, "desc", page + 1)
        : undefined,
      newerCursor:
        newerCursor && page > 1
          ? navigationCursor(newerCursor, "asc", page - 1)
          : undefined,
    },
    turns: selectedTurns.map(preserveHistoryTimestamps),
    detailCursor: backwardsCursor
      ? encodeCursor({ threadId, value: backwardsCursor, sortDirection })
      : undefined,
  };
}

export async function readHistoryDetailTurns(
  transport: AppServerTransport,
  threadId: string,
  encoded: string,
): Promise<JsonRecord[]> {
  const cursor = decodeCursor(encoded, threadId);
  if (cursor.page !== undefined) throw new TimelineHistoryCursorError();
  const anchor = await listTurns(transport, {
    threadId,
    sortDirection: reverse(cursor.sortDirection),
    limit: 1,
    cursor: cursor.value,
    itemsView: "notLoaded",
  });
  if (!anchor.backwardsCursor) return [];
  const { turns } = await listTurns(transport, {
    threadId,
    sortDirection: cursor.sortDirection,
    limit: TURNS_PER_PAGE + 1,
    cursor: anchor.backwardsCursor,
    itemsView: "full",
  });
  return cursor.sortDirection === "desc" ? turns.reverse() : turns;
}
