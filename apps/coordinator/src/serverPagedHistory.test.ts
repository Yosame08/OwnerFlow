import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrowserState,
  Conversation,
  ConversationTimelinePage,
  CoordinatorEvent,
  Message,
  PersistedStateV1,
  StateEnvelope,
  TimelineItem,
} from "@ownerflow/shared";
import { expect, onTestFinished, test, vi } from "vitest";
import { AppServerRequestError } from "./app-server/client";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";
import { createDeferredPromise } from "./support/deferred";
import type { JsonRecord } from "./support/json";

const projectId = "project-history";
const ownerId = "owner-history";
const conversationId = ownerId + "-conversation";
const threadId = "thread-history";
const closedThreadId = "thread-closed";
const sessionId = "session-history";
const now = "2026-12-31T00:00:00.000Z";

function assistantItem(id: string, text = id): JsonRecord {
  return { type: "agentMessage", id, text };
}

function commandItem(id: string): JsonRecord {
  return {
    type: "commandExecution",
    id,
    command: "pnpm check",
    status: "completed",
    aggregatedOutput: "Saved command output for " + id,
  };
}

function liveMessage(id: string, body: string): Message {
  return {
    kind: "message",
    id,
    body,
    authorKind: "owner",
    authorLabel: "History Owner",
    createdAt: now,
    deliveryStatus: "sent",
  };
}

async function startServer(
  configureProject?: (project: PersistedStateV1["projects"][number]) => void,
) {
  const root = await mkdtemp(join(tmpdir(), "ownerflow-paged-history-"));
  const repo = join(root, "repo");
  const data = join(root, "data");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  vi.stubEnv("OWNERFLOW_DATA_DIR", data);

  const project: PersistedStateV1["projects"][number] = {
    id: projectId,
    name: "History Project",
    repoRoot: repo,
    gitCommonDir: join(repo, ".git"),
    trust: "trusted",
    importedAt: now,
    defaultBranch: "main",
    owners: [
      {
        id: ownerId,
        clientCreateOwnerId: "history-owner-create",
        name: "History Owner",
        prompt: "Review",
        branch: "main",
        worktreePath: repo,
        threadId,
      },
    ],
  };
  const persisted: PersistedStateV1 = {
    version: 1,
    activeProjectId: projectId,
    projects: [
      project,
      {
        ...project,
        id: "closed-project",
        open: false,
        owners: [
          {
            ...project.owners[0]!,
            id: "closed-owner",
            threadId: closedThreadId,
          },
        ],
      },
    ],
    temporarySessions: [
      {
        id: sessionId,
        title: "History Temporary Session",
        clientCreateTemporarySessionId: "history-session-create",
        threadId: "thread-temporary",
        scratchPath: join(root, "scratch"),
        presetKind: "owner",
        presetId: "owner-default",
        model: "gpt-5",
        permissions: { network: false, localRead: true, localWrite: false },
        createdAt: now,
        updatedAt: now,
        open: false,
        developerInstructions: "",
      },
    ],
  };
  configureProject?.(project);

  const stored = new Map<string, JsonRecord[]>([
    [
      threadId,
      Array.from({ length: 25 }, (_, index) => ({
        id: "turn-" + index,
        status: "completed",
        items: [assistantItem("message-" + index)],
      })),
    ],
    [
      closedThreadId,
      [
        {
          id: "closed-turn",
          status: "completed",
          items: [assistantItem("closed-message")],
        },
      ],
    ],
    [
      "thread-temporary",
      [
        {
          id: "temp-turn",
          status: "completed",
          items: [assistantItem("temporary-message")],
        },
      ],
    ],
  ]);

  const auth = createDeferredPromise<void>();
  const models = createDeferredPromise<void>();
  const historyStarted = createDeferredPromise<void>();
  let beforePage: (() => Promise<void>) | undefined;
  const request = vi.fn(async (method: string, params: JsonRecord) => {
    if (method === "account/read") {
      await auth.promise;
      return { requiresOpenaiAuth: false };
    }
    if (method === "model/list") {
      await models.promise;
      return { data: [] };
    }
    if (method !== "thread/turns/list") {
      throw new Error("Unexpected App Server method " + method);
    }
    if (params.itemsView === "full") {
      historyStarted.resolve();
      await beforePage?.();
    }
    const turns = stored.get(String(params.threadId)) ?? [];
    const ordered =
      params.sortDirection === "desc" ? [...turns].reverse() : turns;
    const cursor =
      typeof params.cursor === "string"
        ? (JSON.parse(params.cursor) as { id: string; includeAnchor: boolean })
        : undefined;
    const anchor = cursor
      ? ordered.findIndex((turn) => turn.id === cursor.id)
      : 0;
    if (anchor < 0) {
      throw new AppServerRequestError({
        appServerCode: -32600,
        message: "invalid cursor: missing turn",
      });
    }
    const start = anchor + Number(cursor?.includeAnchor === false);
    const result = ordered.slice(start, start + Number(params.limit));
    return {
      data: result.map((turn) => ({
        ...turn,
        items: params.itemsView === "notLoaded" ? [] : turn.items,
        itemsView: params.itemsView,
      })),
      nextCursor:
        start + result.length < ordered.length
          ? JSON.stringify({ id: result.at(-1)?.id, includeAnchor: false })
          : null,
      backwardsCursor: result.length
        ? JSON.stringify({ id: result[0]?.id, includeAnchor: true })
        : null,
    };
  });
  const transport: AppServerTransport = {
    supportsPagedHistory: true,
    initialize: async () => ({}),
    request: <T>(method: string, params: unknown) =>
      request(method, params as JsonRecord) as Promise<T>,
    notify: async () => {},
    respond: async () => {},
    reject: async () => {},
    stop: () => {},
  };
  const server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => transport,
    persistedStateReader: async () => persisted,
    persistedStateWriter: async () => {},
  });
  onTestFinished(async () => {
    auth.resolve();
    models.resolve();
    await server.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  function timeline(
    page = 0,
    cursor?: string,
    scope = { projectId, conversationId },
  ) {
    const query = new URLSearchParams({
      ...scope,
      page: String(page),
      ...(cursor ? { cursor } : {}),
    });
    return fetch(server.url + "/api/conversation-timeline?" + query);
  }
  async function readPage(page = 0, cursor?: string) {
    const response = await timeline(page, cursor);
    expect(response.status).toBe(200);
    return (await response.json()) as ConversationTimelinePage;
  }

  function updateLiveTimeline(items: TimelineItem[], id = conversationId) {
    const runtime = server.runtime as unknown as {
      state: BrowserState;
      nextRevision(): number;
      emit(event: CoordinatorEvent): void;
    };
    const state = runtime.state;
    const current = state.projects.find((entry) => entry.id === projectId)!;
    const conversation: Conversation = {
      ...current.conversations.find((entry) => entry.id === id)!,
      timelineItems: items,
      messages: items.filter(
        (item): item is Message => item.kind === "message",
      ),
    };
    const revision = runtime.nextRevision();
    runtime.state = {
      ...state,
      revision,
      projects: state.projects.map((entry) =>
        entry.id === projectId
          ? {
              ...entry,
              conversations: entry.conversations.map((candidate) =>
                candidate.id === id ? conversation : candidate,
              ),
            }
          : entry,
      ),
    };
    return { revision, emit: (event: CoordinatorEvent) => runtime.emit(event) };
  }

  return {
    auth,
    models,
    stored,
    server,
    timeline,
    readPage,
    request,
    updateLiveTimeline,
    historyStarted,
    setBeforePage: (handler: () => Promise<void>) => {
      beforePage = handler;
    },
  };
}

test("keeps Protocol conversations and activity details local in a paged App Server project", async () => {
  const protocolOwnerId = "protocol-owner";
  const protocolWorkerId = "protocol-worker";
  const setup = await startServer((project) => {
    project.owners.push({
      ...project.owners[0]!,
      id: protocolOwnerId,
      clientCreateOwnerId: "protocol-owner-create",
      threadId: "protocol-owner-runtime",
      runtimeKind: "protocol",
    });
    project.workers = [
      {
        id: protocolWorkerId,
        ownerId,
        clientCreateWorkerId: "protocol-worker-create",
        name: "Protocol Worker",
        task: "Review",
        prompt: "Review",
        presetId: "implementation-worker",
        model: "gpt-5",
        threadId: "protocol-worker-runtime",
        runtimeKind: "protocol",
        workspaceAccess: "read-only",
        createdAt: now,
      },
    ];
  });
  await setup.server.runtime.initialSnapshot();
  const historyTransport = vi.spyOn(setup.server.runtime, "historyTransport");

  for (const id of [protocolOwnerId, protocolWorkerId]) {
    const scope = { projectId, conversationId: id + "-conversation" };
    setup.updateLiveTimeline(
      [
        liveMessage(id + "-message", "Local message"),
        {
          kind: "activity",
          id: id + "-command",
          activityType: "command",
          status: "completed",
          title: "Ran command",
          detail: "Local output",
        },
      ],
      scope.conversationId,
    );

    const response = await setup.timeline(0, undefined, scope);
    expect(response.status).toBe(200);
    const page = (await response.json()) as ConversationTimelinePage;
    expect(page.hasOlder).toBeUndefined();
    expect(page.items).toMatchObject([
      { id: id + "-message", body: "Local message" },
      { id: id + "-command", detailUrl: expect.any(String) },
    ]);
    const activity = page.items.find((item) => item.kind === "activity");
    const responseDetail = await fetch(setup.server.url + activity?.detailUrl);
    expect(await responseDetail.json()).toEqual({ detail: "Local output" });
    const query = new URLSearchParams({
      ...scope,
      itemId: "missing",
      historyCursor: "cursor-from-a-prior-page",
    });
    const missing = await fetch(
      setup.server.url + "/api/activity-details?" + query,
    );
    expect(missing.status).toBe(404);
  }

  expect(historyTransport).not.toHaveBeenCalled();
  setup.auth.resolve();
  const appServerPage = await setup.readPage();
  expect(appServerPage.hasOlder).toBe(true);
  expect(historyTransport).toHaveBeenCalledTimes(1);
});

test("refreshes ready paged state in the background and shares concurrent refreshes", async () => {
  const setup = await startServer();
  setup.auth.resolve();
  setup.models.resolve();
  await setup.server.runtime.start();
  expect(setup.server.runtime.snapshot().runtime.status).toBe("ready");

  const releaseGit = createDeferredPromise<void>();
  onTestFinished(() => releaseGit.resolve());
  const git = vi.spyOn(setup.server.runtime, "refreshGitStatuses");
  git.mockImplementationOnce(async () => {
    await releaseGit.promise;
    return setup.server.runtime.snapshot();
  });
  const models = vi.spyOn(setup.server.runtime, "refreshModelCatalog");
  const headers = { "x-ownerflow-timeline": "paged" };
  const first = await fetch(setup.server.url + "/api/state", { headers });
  expect(first.status).toBe(200);
  const snapshot = (await first.json()) as StateEnvelope;
  expect(snapshot.state.runtime.status).toBe("ready");
  expect(git).toHaveBeenCalledTimes(1);
  expect(models).not.toHaveBeenCalled();

  const concurrent = await fetch(setup.server.url + "/api/state", {
    headers: {
      ...headers,
      "if-none-match": first.headers.get("etag")!,
    },
  });
  expect(concurrent.status).toBe(304);
  expect(git).toHaveBeenCalledTimes(1);

  releaseGit.resolve();
  await vi.waitFor(() => expect(models).toHaveBeenCalledTimes(1));
  await models.mock.results[0]?.value;
  expect(git).toHaveBeenCalledTimes(1);
  expect(setup.server.runtime.snapshot().revision).toBe(snapshot.revision);
});

test("serves the cold HTTP skeleton before auth and history before models or any resume", async () => {
  const setup = await startServer();
  const git = vi.spyOn(setup.server.runtime, "refreshGitStatuses");
  const response = await fetch(setup.server.url + "/api/state", {
    headers: { "x-ownerflow-timeline": "paged" },
  });
  expect(response.status).toBe(200);
  const envelope = (await response.json()) as StateEnvelope;
  expect(envelope.state.runtime.status).toBe("starting");
  expect(envelope.state.projects[0]).toMatchObject({
    id: projectId,
    conversations: [{ id: conversationId, timelineItems: [] }],
    agents: [{ id: ownerId, status: "Unknown" }],
  });
  expect(git).not.toHaveBeenCalled();
  expect(setup.request.mock.calls.map(([method]) => method)).toEqual([
    "account/read",
  ]);

  const pagePromise = setup.readPage();
  setup.auth.resolve();
  const page = await pagePromise;
  expect(page.items.map((item) => item.id)).toEqual(
    Array.from({ length: 8 }, (_, index) => "message-" + (index + 17)),
  );
  expect(page.hasOlder).toBe(true);
  expect(
    setup.request.mock.calls.filter(
      ([, params]) => params.itemsView === "full",
    ),
  ).toEqual([
    [
      "thread/turns/list",
      {
        threadId,
        limit: 8,
        cursor: undefined,
        sortDirection: "desc",
        itemsView: "full",
      },
    ],
  ]);
  expect(setup.request).not.toHaveBeenCalledWith(
    "thread/resume",
    expect.anything(),
  );
});

test("pages both directions across whole turns and reads scoped stale-independent details", async () => {
  const setup = await startServer();
  const turn = setup.stored.get(threadId)![9]!;
  turn.items = [
    ...Array.from({ length: 270 }, (_, index) =>
      assistantItem("large-" + index),
    ),
    commandItem("older-command"),
  ];
  setup.auth.resolve();
  setup.models.resolve();
  await setup.server.runtime.start();

  const page0 = await setup.readPage();
  const page1 = await setup.readPage(1, page0.olderCursor);
  expect(page1).toMatchObject({ page: 1, pageCount: 3, hasOlder: true });
  expect(page1.items).toHaveLength(278);
  expect(page1.items.at(0)?.id).toBe("large-0");
  expect(page1.items.at(-1)?.id).toBe("message-16");

  const page2 = await setup.readPage(2, page1.olderCursor);
  const page3 = await setup.readPage(3, page2.olderCursor);
  expect(page3).toMatchObject({
    page: 3,
    pageCount: 4,
    hasOlder: false,
    items: [{ id: "message-0" }],
  });
  expect(
    (await setup.readPage(2, page3.newerCursor)).items.map((item) => item.id),
  ).toEqual(page2.items.map((item) => item.id));
  const backToPage1 = await setup.readPage(1, page2.newerCursor);
  expect(backToPage1.items.map((item) => item.id)).toEqual(
    page1.items.map((item) => item.id),
  );
  const forwardAgain = await setup.readPage(2, backToPage1.olderCursor);
  expect(forwardAgain.items.map((item) => item.id)).toEqual(
    page2.items.map((item) => item.id),
  );
  expect(
    new Set(
      [page0, page1, page2, page3].flatMap((page) =>
        page.items.map((item) => item.id),
      ),
    ).size,
  ).toBe(
    page0.items.length +
      page1.items.length +
      page2.items.length +
      page3.items.length,
  );

  for (const historyPage of [page1, backToPage1]) {
    const command = historyPage.items.find(
      (item) => item.id === "older-command",
    );
    expect(command).toMatchObject({ kind: "activity" });
    expect(command).not.toHaveProperty("detail");
    const detailUrl =
      command?.kind === "activity" ? command.detailUrl : undefined;
    expect(detailUrl).toBeDefined();
    const detail = await fetch(setup.server.url + detailUrl);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toEqual({
      detail: "Saved command output for older-command",
    });
  }

  const closedOwner = {
    projectId: "closed-project",
    conversationId: "closed-owner-conversation",
  };
  const closedPage = await setup.timeline(0, undefined, closedOwner);
  expect(await closedPage.json()).toMatchObject({
    items: [{ id: "closed-message" }],
  });
  expect((await setup.timeline(1, page0.olderCursor, closedOwner)).status).toBe(
    409,
  );
  expect(
    (
      await setup.timeline(0, undefined, {
        projectId,
        conversationId: closedOwner.conversationId,
      })
    ).status,
  ).toBe(404);
  const sessionQuery = new URLSearchParams({
    sessionId,
    conversationId:
      setup.server.runtime.snapshot().temporarySessions![0]!.conversation.id,
  });
  const temporary = await fetch(
    setup.server.url + "/api/conversation-timeline?" + sessionQuery,
  );
  expect(await temporary.json()).toMatchObject({
    items: [{ id: "temporary-message" }],
  });
  expect(setup.request).not.toHaveBeenCalledWith(
    "thread/resume",
    expect.anything(),
  );
});

test("combines live state and pins while the provider page is in flight", async () => {
  const setup = await startServer();
  setup.stored.get(threadId)!.at(-1)!.items = [
    assistantItem("message-24", "Provider copy"),
    commandItem("live-command"),
    assistantItem("removed-during-read"),
    { ...assistantItem("saved-reply"), startedAtMs: 1234, completedAtMs: 5678 },
  ];
  const release = createDeferredPromise<void>();
  onTestFinished(() => release.resolve());
  setup.setBeforePage(() => release.promise);
  setup.auth.resolve();
  setup.models.resolve();
  await setup.server.runtime.start();
  const pagePromise = setup.readPage();
  await setup.historyStarted.promise;
  const live = setup.updateLiveTimeline([
    liveMessage("message-24", "Live copy"),
    {
      kind: "activity",
      id: "live-command",
      activityType: "command",
      title: "Ran command",
      status: "completed",
      detail: "Latest output from memory",
    },
    liveMessage("recent", "New live message"),
    liveMessage("saved-reply", "Saved reply from memory"),
    {
      ...liveMessage("queued", "Waiting"),
      kind: "message",
      deliveryStatus: "queued",
      dispatchMode: "queue",
    },
    {
      kind: "action",
      id: "approval",
      status: "pending",
      title: "Approve",
      actionKind: "item/commandExecution/requestApproval",
      itemId: "live-command",
      threadId,
      turnId: "turn-24",
      startedAtMs: 1,
    },
  ]);
  live.emit({
    type: "turn.updated",
    revision: live.revision,
    projectId,
    conversationId,
    removedItemIds: ["removed-during-read"],
  });
  release.resolve();
  const page = await pagePromise;
  expect(page.revision).toBe(live.revision);
  expect(page.items.slice(-4)).toMatchObject([
    { id: "message-24", body: "Live copy" },
    { id: "live-command", kind: "activity" },
    { id: "recent", body: "New live message" },
    {
      id: "saved-reply",
      body: "Saved reply from memory",
      timestamp: "1970-01-01T00:00:05.678Z",
    },
  ]);
  const scopedItems = page.items.map((item) => item.id);
  expect(scopedItems.filter((id) => id === "message-24")).toHaveLength(1);
  expect(scopedItems).not.toContain("queued");
  expect(scopedItems).not.toContain("approval");
  expect(scopedItems).not.toContain("removed-during-read");
  const command = page.items.at(-3);
  const detailUrl =
    command?.kind === "activity" ? command.detailUrl : undefined;
  const detail = await fetch(setup.server.url + detailUrl);
  expect(await detail.json()).toEqual({ detail: "Latest output from memory" });
  expect(
    setup.request.mock.calls.filter(
      ([, params]) => params.itemsView === "full",
    ),
  ).toHaveLength(1);
  const stateResponse = await fetch(setup.server.url + "/api/state", {
    headers: { "x-ownerflow-timeline": "paged" },
  });
  const { state } = (await stateResponse.json()) as StateEnvelope;
  expect(
    state.projects[0]?.conversations[0]?.timelineItems?.map((item) => item.id),
  ).toEqual(["queued", "approval"]);
});

test("distinguishes unmaterialized threads, provider failures, and replaced history", async () => {
  const setup = await startServer();
  setup.auth.resolve();
  setup.models.resolve();
  await setup.server.runtime.start();
  setup.setBeforePage(async () => {
    throw new AppServerRequestError({
      appServerCode: -32600,
      message:
        "thread " +
        threadId +
        " is not materialized yet; thread/turns/list is unavailable before first user message",
    });
  });
  expect(await setup.readPage()).toMatchObject({
    page: 0,
    pageCount: 1,
    hasOlder: false,
    items: [],
  });
  setup.setBeforePage(async () => {
    throw new Error("History read failed");
  });
  const failed = await setup.timeline();
  expect(failed.status).toBe(500);
  expect(await failed.json()).toMatchObject({ detail: "History read failed" });
  expect((await setup.timeline(1, "malformed")).status).toBe(409);
  setup.setBeforePage(async () => {});
  const initial = await setup.readPage();
  setup.stored.set(threadId, []);
  expect((await setup.timeline(1, initial.olderCursor)).status).toBe(409);
  expect(await setup.readPage()).toMatchObject({ hasOlder: false, items: [] });

  const started = createDeferredPromise<void>();
  const release = createDeferredPromise<void>();
  onTestFinished(() => release.resolve());
  setup.setBeforePage(async () => {
    started.resolve();
    await release.promise;
  });
  const pending = setup.timeline();
  await started.promise;
  const { revision, emit } = setup.updateLiveTimeline([]);
  emit({
    type: "conversation.historyReplaced",
    projectId,
    conversationId,
    revision,
  });
  release.resolve();
  expect((await pending).status).toBe(409);
  expect(setup.request).not.toHaveBeenCalledWith(
    "thread/resume",
    expect.anything(),
  );
});
