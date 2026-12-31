import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PersistedQueuedMessageV1,
  PersistedStateV1,
} from "@ownerflow/shared";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  AppServerRequestError,
  type AppServerHandlers,
} from "./app-server/client";
import { Coordinator, type AppServerTransport } from "./coordinator";
import { CoordinatorLogger } from "./diagnostics/logger";
import { MessageAttachmentStore } from "./messaging/attachments";
import { createDeferredPromise } from "./support/deferred";
import type { JsonRecord } from "./support/json";
import { temporarySessionScratchPath } from "./support/paths";

const now = "2026-12-31T00:00:00.000Z";
const ownerId = "owner-test";
const ownerThread = "thread-owner";
const workerId = "worker-test";
const workerThread = "thread-worker";
const sessionId = "temporary-test";
const sessionThread = "thread-temporary";
const projectId = "project-test";

async function setup(configure?: (state: PersistedStateV1) => void) {
  const root = await mkdtemp(join(tmpdir(), "ownerflow-lazy-startup-"));
  vi.stubEnv("OWNERFLOW_DATA_DIR", join(root, "data"));
  const repo = join(root, "repo");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  const scratchPath = temporarySessionScratchPath(sessionId);
  await mkdir(scratchPath, { recursive: true });
  let state: PersistedStateV1 = {
    version: 1,
    activeProjectId: projectId,
    projects: [
      {
        id: projectId,
        name: "Lazy startup",
        repoRoot: repo,
        gitCommonDir: join(repo, ".git"),
        defaultBranch: "main",
        importedAt: now,
        trust: "trusted",
        owners: [
          {
            id: ownerId,
            clientCreateOwnerId: "owner-create",
            name: "Test Owner",
            prompt: "Review",
            branch: "main",
            worktreePath: repo,
            threadId: ownerThread,
          },
        ],
        workers: [
          {
            id: workerId,
            ownerId,
            clientCreateWorkerId: "worker-create",
            name: "Test Worker",
            task: "Review",
            prompt: "Review carefully",
            presetId: "implementation-worker",
            model: "gpt-5",
            threadId: workerThread,
            workspaceAccess: "read-only",
            createdAt: now,
          },
        ],
      },
    ],
    temporarySessions: [
      {
        id: sessionId,
        clientCreateTemporarySessionId: "temporary-create",
        title: "Test Temporary",
        threadId: sessionThread,
        scratchPath,
        presetKind: "owner",
        presetId: "owner-profile",
        model: "gpt-5",
        permissions: { network: false, localRead: true, localWrite: false },
        createdAt: now,
        updatedAt: now,
        developerInstructions: "Review",
      },
    ],
  };
  configure?.(state);

  const auth = createDeferredPromise<void>();
  const models = createDeferredPromise<void>();
  const turns = new Map<string, JsonRecord>();
  const requestHooks = new Map<string, () => Promise<void>>();
  let handlers: AppServerHandlers;
  const request = vi.fn(async (method: string, params: JsonRecord) => {
    const threadId = String(params.threadId);
    await requestHooks.get(method + ":" + threadId)?.();
    switch (method) {
      case "account/read":
        await auth.promise;
        return { requiresOpenaiAuth: false };
      case "model/list":
        await models.promise;
        return { data: [] };
      case "config/read":
        return { config: { projects: { [repo]: { trust_level: "trusted" } } } };
      case "thread/turns/list": {
        const turn = turns.get(threadId);
        return { data: turn ? [turn] : [] };
      }
      case "thread/resume":
        return {
          thread: {
            id: threadId,
            status: {
              type:
                turns.get(threadId)?.status === "inProgress"
                  ? "active"
                  : "idle",
            },
          },
          sandbox: { type: "readOnly" },
        };
      case "thread/unsubscribe":
        return { status: "notLoaded" };
      case "turn/start": {
        const turn = {
          id: threadId + "-sent",
          status: "inProgress",
          items: [],
        };
        turns.set(threadId, turn);
        return { turn };
      }
      case "turn/interrupt": {
        const turn = { id: params.turnId, status: "interrupted", items: [] };
        turns.set(threadId, turn);
        handlers.onNotification({
          method: "turn/completed",
          params: { threadId, turn },
        });
        return {};
      }
      default:
        throw new Error("Unexpected App Server method " + method);
    }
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
  const logger = new CoordinatorLogger();
  vi.spyOn(logger, "log").mockResolvedValue(undefined);
  const coordinator = new Coordinator({
    logger,
    createAppServer: (events) => {
      handlers = events;
      return transport;
    },
    persistedStateReader: async () => state,
    persistedStateWriter: async (updated) => {
      state = updated;
    },
  });
  onTestFinished(async () => {
    auth.resolve();
    models.resolve();
    await coordinator.shutdown();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  return {
    auth,
    models,
    turns,
    coordinator,
    transport,
    request,
    requestHooks,
    state: () => state,
    notify: (event: JsonRecord) => handlers.onNotification(event),
  };
}

test("publishes the cold skeleton and authenticates history independently of Git and models", async () => {
  const { coordinator, auth, models, transport, request } = await setup();
  const releaseGit = createDeferredPromise<void>();
  onTestFinished(() => releaseGit.resolve());
  const git = vi
    .spyOn(coordinator, "refreshGitStatuses")
    .mockImplementation(async () => {
      await releaseGit.promise;
      return coordinator.snapshot();
    });
  const skeleton = await coordinator.initialSnapshot();
  expect(skeleton).toMatchObject({
    runtime: { status: "starting" },
    activeProjectId: projectId,
    projects: [
      {
        id: projectId,
        agents: [
          { id: ownerId, status: "Unknown" },
          { id: workerId, status: "Unknown" },
        ],
        workers: [{ id: workerId, status: "Unknown" }],
      },
    ],
    temporarySessions: [{ id: sessionId, status: "Unknown" }],
  });
  expect(git).not.toHaveBeenCalled();
  const authenticated = coordinator.historyTransport();
  auth.resolve();
  await expect(authenticated).resolves.toBe(transport);
  expect(coordinator.snapshot().runtime.status).toBe("starting");
  expect(request).not.toHaveBeenCalledWith("thread/resume", expect.anything());
  releaseGit.resolve();
  models.resolve();
  await coordinator.start();
});

test("serializes bounded background probes and leaves idle threads deferred until the first send", async () => {
  const { coordinator, auth, models, request, requestHooks } = await setup();
  const releaseProbe = createDeferredPromise<void>();
  onTestFinished(() => releaseProbe.resolve());
  requestHooks.set(
    "thread/turns/list:" + ownerThread,
    () => releaseProbe.promise,
  );
  auth.resolve();
  models.resolve();
  await coordinator.start();
  expect(
    request.mock.calls.filter(([method]) => method === "thread/turns/list"),
  ).toEqual([
    [
      "thread/turns/list",
      {
        threadId: ownerThread,
        limit: 1,
        sortDirection: "desc",
        itemsView: "notLoaded",
      },
    ],
  ]);
  releaseProbe.resolve();
  await vi.waitFor(() => {
    expect(coordinator.snapshot().temporarySessions?.[0]?.status).toBe("Idle");
  });
  expect(request).not.toHaveBeenCalledWith("thread/resume", expect.anything());
  const releaseResume = createDeferredPromise<void>();
  onTestFinished(() => releaseResume.resolve());
  requestHooks.set("thread/resume:" + ownerThread, () => releaseResume.promise);
  const message = { clientUserMessageId: "first-send", body: "First message" };
  const first = coordinator.sendMessage(ownerId, message);
  const duplicate = coordinator.sendMessage(ownerId, message);
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "thread/resume",
      expect.objectContaining({ threadId: ownerThread, excludeTurns: true }),
    ),
  );
  releaseResume.resolve();
  await expect(Promise.all([first, duplicate])).resolves.toEqual([
    expect.objectContaining({ accepted: true }),
    expect.objectContaining({ accepted: true }),
  ]);
  expect(
    request.mock.calls.filter(([method]) => method === "thread/resume"),
  ).toHaveLength(1);
  expect(
    request.mock.calls.filter(([method]) => method === "turn/start"),
  ).toHaveLength(1);
});

test("activates a selected temporary session while a background probe is pending", async () => {
  const { coordinator, auth, models, request, requestHooks } = await setup();
  const releaseProbe = createDeferredPromise<void>();
  onTestFinished(() => releaseProbe.resolve());
  requestHooks.set(
    "thread/turns/list:" + ownerThread,
    () => releaseProbe.promise,
  );
  requestHooks.set("thread/turns/list:" + sessionThread, async () => {
    throw new AppServerRequestError({
      appServerCode: -32600,
      message:
        "thread " +
        sessionThread +
        " is not materialized yet; thread/turns/list is unavailable before first user message",
    });
  });
  auth.resolve();
  models.resolve();
  await coordinator.start();
  const send = coordinator.sendTemporarySessionMessage(sessionId, {
    clientUserMessageId: "temporary-first-send",
    body: "Review these notes",
  });
  await expect(send).resolves.toMatchObject({
    accepted: true,
    turnId: sessionThread + "-sent",
  });
  expect(request).toHaveBeenCalledWith(
    "thread/resume",
    expect.objectContaining({
      threadId: sessionThread,
      excludeTurns: true,
    }),
  );
  expect(coordinator.snapshot().projects[0]?.agents[0]?.status).toBe("Unknown");
  releaseProbe.resolve();
});

test("projects oldest-first history items with durable message attribution and compaction IDs", async () => {
  const messageId = "accepted-worker-notice";
  const { coordinator, request } = await setup((state) => {
    state.userMessageOutcomes = [
      {
        version: 1,
        clientUserMessageId: messageId,
        targetKind: "agent",
        targetId: ownerId,
        projectId,
        body: "Review completed",
        sender: { kind: "worker", name: "Test Worker", workerId },
        dispatchMode: "queue",
        outcome: "accepted",
        turnId: "turn-1",
        createdAt: now,
      },
    ];
    state.projects[0]!.compactionMarkers = [
      {
        ownerId,
        threadId: ownerThread,
        clientCompactionId: "compaction-id",
        itemId: "local-marker",
        providerItemId: "provider-marker",
        createdAt: now,
        completed: true,
      },
    ];
  });
  const before = await coordinator.initialSnapshot();
  expect(
    coordinator.projectHistoryItems(
      projectId,
      undefined,
      ownerId + "-conversation",
      [
        {
          id: "turn-1",
          items: [
            {
              id: "provider-message",
              type: "userMessage",
              clientId: messageId,
              content: [{ type: "text", text: "Worker: Review completed" }],
            },
          ],
        },
        {
          id: "turn-2",
          items: [{ id: "provider-marker", type: "contextCompaction" }],
        },
      ],
    ),
  ).toEqual([
    expect.objectContaining({
      kind: "message",
      turnId: "turn-1",
      itemId: "provider-message",
      body: "Review completed",
      authorKind: "worker",
    }),
    expect.objectContaining({
      kind: "activity",
      id: "local-marker",
      activityType: "compaction",
    }),
  ]);
  expect(coordinator.snapshot()).toBe(before);
  expect(request).not.toHaveBeenCalledWith("thread/resume", expect.anything());
});

test("closes an unloaded project and sends after reopening without a second resume", async () => {
  const { coordinator, auth, models, request, state } = await setup();
  auth.resolve();
  models.resolve();
  await coordinator.start();
  await expect(
    coordinator.closeProject(projectId, { clientCloseProjectId: "close" }),
  ).resolves.toMatchObject({ accepted: true, project: { open: false } });
  expect(request).not.toHaveBeenCalledWith("thread/resume", expect.anything());

  const initial = state().projects[0]!;
  await coordinator.importProject({
    repoPath: initial.repoRoot,
    projectName: initial.name,
    canonicalRoot: initial.repoRoot,
    expectedHead: null,
  });
  await expect(
    coordinator.sendMessage(ownerId, {
      clientUserMessageId: "reopened-send",
      body: "Continue",
    }),
  ).resolves.toMatchObject({ accepted: true, turnId: ownerThread + "-sent" });
  expect(
    request.mock.calls.filter(
      ([method, params]) =>
        method === "thread/resume" && params.threadId === ownerThread,
    ),
  ).toHaveLength(1);
});

test("interrupts a cold active Worker and resumes its Owner to deliver the terminal notice", async () => {
  const { coordinator, auth, models, turns, request } = await setup();
  turns.set(workerThread, {
    id: "cold-active",
    status: "inProgress",
    items: [],
  });
  auth.resolve();
  models.resolve();
  await coordinator.start();
  await vi.waitFor(() =>
    expect(coordinator.snapshot().projects[0]?.workers?.[0]?.status).toBe(
      "Interrupted",
    ),
  );
  expect(request).toHaveBeenCalledWith(
    "thread/resume",
    expect.objectContaining({ threadId: workerThread, excludeTurns: true }),
  );
  expect(request).toHaveBeenCalledWith("turn/interrupt", {
    threadId: workerThread,
    turnId: "cold-active",
  });
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "turn/start",
      expect.objectContaining({ threadId: ownerThread }),
    ),
  );
  expect(
    request.mock.calls.filter(
      ([method, params]) =>
        method === "thread/resume" && params.threadId === workerThread,
    ),
  ).toHaveLength(1);
  expect(request).not.toHaveBeenCalledWith(
    "thread/resume",
    expect.objectContaining({ threadId: sessionThread }),
  );
});

test("resumes the Owner for a persisted automatic Worker notice without bypassing an uncertain FIFO head", async () => {
  function queued(clientUserMessageId: string): PersistedQueuedMessageV1 {
    return {
      version: 1,
      clientUserMessageId,
      targetKind: "agent",
      targetId: ownerId,
      projectId,
      threadId: ownerThread,
      conversationId: ownerId + "-conversation",
      body: clientUserMessageId,
      dispatchMode: "queue",
      createdAt: now,
    };
  }
  const { coordinator, auth, models, request, state } = await setup(
    (initial) => {
      initial.queuedMessages = [
        { ...queued("uncertain"), outcomeUnknown: true, requiresRetry: true },
        {
          ...queued("worker-notice"),
          sender: { kind: "worker", name: "Test Worker", workerId },
        },
      ];
    },
  );
  auth.resolve();
  models.resolve();
  await coordinator.start();
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "thread/resume",
      expect.objectContaining({ threadId: ownerThread, excludeTurns: true }),
    ),
  );
  expect(request).not.toHaveBeenCalledWith("turn/start", expect.anything());
  expect(
    state().queuedMessages?.map((message) => message.clientUserMessageId),
  ).toEqual(["uncertain", "worker-notice"]);
});

test("publishes startup errors after the initial skeleton", async () => {
  const { coordinator, auth, models } = await setup();
  const cleanup = vi
    .spyOn(MessageAttachmentStore.prototype, "cleanupDrafts")
    .mockRejectedValueOnce(new Error("Cannot clean up message drafts"));
  onTestFinished(() => {
    cleanup.mockRestore();
  });
  models.resolve();
  await expect(coordinator.initialSnapshot()).resolves.toMatchObject({
    runtime: { status: "starting" },
  });
  const events = vi.fn();
  coordinator.subscribe(events);
  auth.resolve();
  await expect(coordinator.start()).rejects.toThrow(
    "Cannot clean up message drafts",
  );
  expect(events).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "runtime.changed",
      runtime: expect.objectContaining({
        status: "error",
        message: "Coordinator startup failed",
      }),
    }),
  );
});
