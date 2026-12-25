import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Agent,
  PersistedWorkerV1,
  Project,
  Worker,
  WorkerPreset,
} from "@ownerflow/shared";
import { WORKER_PRESET_INHERIT_OWNER } from "@ownerflow/shared";
import { afterEach, expect, test, vi } from "vitest";
import {
  WorkerCreationController,
  type WorkerCreationControllerHost,
} from "./creation";
import { resolveWorkerCreationSettings } from "../settings/modelSelection";

let dataDirectory = "";
afterEach(async () => {
  vi.unstubAllEnvs();
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
  dataDirectory = "";
});

test("removes an unpersisted Worker's temporary documents after thread-start failure", async () => {
  const owner = {
    id: "owner-a",
    kind: "owner",
    name: "Owner",
    prompt: "Coordinate work.",
    model: "gpt-5",
    status: "Idle",
    origin: "live",
    conversationId: "owner-a-conversation",
    threadId: "thread-owner-a",
    worktreeOrigin: "source",
    worktreePath: "/work/project-a",
  } as Agent;
  const project = {
    id: "project-a",
    name: "Project A",
    repoPath: "/work/project-a",
    repoRoot: "/work/project-a",
    gitCommonDir: "/work/project-a/.git",
    agents: [owner],
    workers: [],
    conversations: [],
    memory: [],
    expandedFolderIds: [],
    ownerRequests: [],
  } as unknown as Project;
  const preset = {
    recordId: "preset-a",
    name: "Review Worker",
    model: "gpt-5",
    effort: "medium",
    prompt: "Review the requested change.",
    workspaceAccess: "workspace-write",
    origin: "seed",
    seedId: "review-worker",
    createdAt: "2026-11-08T00:00:00.000Z",
    updatedAt: "2026-11-08T00:00:00.000Z",
  } as WorkerPreset;
  let startedThreadInput:
    | {
        cwd: string;
        developerInstructions: string;
        runtimeWorkspaceRoots: string[];
      }
    | undefined;
  const removeWorkerTemporaryDocuments = vi.fn(async () => undefined);
  const host = {
    assertAcceptingRequests: vi.fn(),
    assertProjectLifecycleAllowsMutation: vi.fn(),
    getPersistedWorkerByCreateId: vi.fn(() => undefined),
    getWorkerSnapshot: vi.fn(() => undefined),
    getProject: vi.fn(() => project),
    getOwner: vi.fn(() => owner),
    isProtocolOwner: vi.fn(() => false),
    getWorkerPreset: vi.fn(async () => preset),
    createPendingWorkerPresetDraft: vi.fn(async () => ({}) as never),
    resolveWorkerSettings: vi.fn(() => ({ model: "gpt-5", effort: "medium" })),
    allocateWorkerName: vi.fn(() => ({ name: "Worker", release: vi.fn() })),
    prepareWorkerArtifactStaging: vi.fn(async () => "/data/staging/worker-a"),
    removeWorkerArtifactStaging: vi.fn(async () => undefined),
    prepareWorkerTemporaryDocuments: vi.fn(async () => "/data/temp/worker-a"),
    removeWorkerTemporaryDocuments,
    beginProjectOperation: vi.fn((projectId: string) => ({
      projectId,
      promise: Promise.resolve(),
    })),
    finishProjectOperation: vi.fn(),
    acquireWorkerCreationTransport: vi.fn(async () => ({
      isCurrent: () => true,
      prepareMcpBinding: () => undefined,
      startThread: async (input: {
        cwd: string;
        developerInstructions: string;
        runtimeWorkspaceRoots: string[];
      }) => {
        startedThreadInput = input;
        throw new Error("thread startup failed");
      },
      unsubscribeThread: vi.fn(async () => undefined),
    })),
    persistCreatedWorker: vi.fn(async () => undefined),
    publishCreatedWorker: vi.fn(() => project),
    applyWorkerThreadSnapshot: vi.fn(),
    updateWorkerRuntime: vi.fn(async () => true),
    dispatchWorkerUserMessage: vi.fn(),
    dispatchCreatedWorkerMessage: vi.fn(async () => undefined),
    enqueueWorkerMessageToOwner: vi.fn(async () => undefined),
    refreshProjectGitStatus: vi.fn(async () => project),
    createDeferredPromise: <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    },
    now: () => new Date("2026-11-08T00:00:00.000Z"),
    log: vi.fn(async () => undefined),
  } as unknown as WorkerCreationControllerHost;
  const controller = new WorkerCreationController(host);

  await expect(
    controller.createWorker("project-a", owner.id, {
      clientCreateWorkerId: "create-worker-a",
      task: "Review the change",
      message: "Inspect the diff",
      preset: preset.name,
    }),
  ).rejects.toThrow("thread startup failed");

  expect(startedThreadInput?.developerInstructions).toContain(
    "/data/temp/worker-a",
  );
  expect(startedThreadInput?.developerInstructions).toContain(
    "Do not commit or",
  );
  expect(startedThreadInput?.runtimeWorkspaceRoots).toContain(
    "/data/temp/worker-a",
  );
  expect(startedThreadInput?.cwd).toBe("/work/project-a");
  expect(startedThreadInput?.runtimeWorkspaceRoots).toContain(
    "/work/project-a",
  );
  expect(removeWorkerTemporaryDocuments).toHaveBeenCalledWith(
    "project-a",
    owner.id,
    expect.stringMatching(/^worker-/),
  );
  expect(host.persistCreatedWorker).not.toHaveBeenCalled();
});

test("rejects an over-limit Worker override before resolving project or preset", async () => {
  const host = {
    assertAcceptingRequests: vi.fn(),
    isProtocolOwner: vi.fn(() => false),
  } as unknown as WorkerCreationControllerHost;

  expect(() =>
    new WorkerCreationController(host).createWorker("project-a", "owner-a", {
      clientCreateWorkerId: "over-limit-worker",
      task: "Implement",
      message: "Start",
      custom: "Custom Worker",
      model: "fixture-model",
      effort: "medium",
      systemPrompt: "Prompt",
      workspaceAccess: "read-only",
      modelAutoCompactTokenLimit: 1_000_001,
    }),
  ).toThrow("modelAutoCompactTokenLimit must be an integer from 1 to 1000000");
  expect(host.assertAcceptingRequests).toHaveBeenCalledTimes(1);
});

test.each([
  ["ordinary App Server catalog", ["low"]],
  ["empty App Server effort list", []],
] as const)(
  "rejects App Server custom Worker without effort for the %s before creating a draft",
  async (_label, efforts) => {
    const owner = {
      id: "owner-appserver-custom",
      kind: "owner",
      name: "Owner",
      prompt: "Synthetic prompt",
      model: "fixture-model",
      status: "Idle",
      origin: "live",
      conversationId: "owner-appserver-custom-conversation",
      threadId: "thread-owner-appserver-custom",
      worktreePath: "/synthetic/owner",
    } as Agent;
    const project = {
      id: "project-appserver-custom",
      name: "Project",
      repoPath: owner.worktreePath,
      agents: [owner],
      workers: [],
      conversations: [],
      memory: [],
      expandedFolderIds: [],
      ownerRequests: [],
    } as unknown as Project;
    const draft = vi.fn(async () => ({}) as never);
    const catalog = {
      status: "ready" as const,
      models: [
        {
          id: "fixture-model",
          model: "fixture-model",
          displayName: "Fixture",
          description: "",
          hidden: false,
          isDefault: false,
          defaultReasoningEffort: efforts[0] ?? "",
          supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
            reasoningEffort,
            description: "",
          })),
        },
      ],
    };
    const host = {
      assertAcceptingRequests: vi.fn(),
      assertProjectLifecycleAllowsMutation: vi.fn(),
      getPersistedWorkerByCreateId: vi.fn(() => undefined),
      getWorkerSnapshot: vi.fn(() => undefined),
      getProject: vi.fn(() => project),
      getOwner: vi.fn(() => owner),
      isProtocolOwner: vi.fn(() => false),
      getWorkerPreset: vi.fn(async () => undefined),
      createPendingWorkerPresetDraft: draft,
      resolveWorkerSettings: vi.fn((parent, model, effort) =>
        resolveWorkerCreationSettings(catalog, parent, model, effort),
      ),
    } as unknown as WorkerCreationControllerHost;

    await expect(
      new WorkerCreationController(host).createWorker(project.id, owner.id, {
        clientCreateWorkerId: "missing-effort-" + efforts.length,
        task: "Implement the requested change",
        message: "Start the work",
        custom: "Custom Worker",
        model: "fixture-model",
        systemPrompt: "Synthetic Worker prompt",
        workspaceAccess: "read-only",
      }),
    ).rejects.toThrow("effort is required");
    expect(draft).not.toHaveBeenCalled();
  },
);

test("rejects a missing-effort App Server retry for an existing custom Worker ID", async () => {
  const owner = {
    id: "owner-appserver-retry",
    kind: "owner",
    name: "Owner",
    prompt: "Synthetic prompt",
    model: "fixture-model",
    status: "Idle",
    origin: "live",
    conversationId: "owner-appserver-retry-conversation",
    threadId: "thread-owner-appserver-retry",
    worktreePath: "/synthetic/owner",
  } as Agent;
  const project = {
    id: "project-appserver-retry",
    name: "Project",
    repoPath: owner.worktreePath,
    agents: [owner],
    workers: [],
    conversations: [],
    memory: [],
    expandedFolderIds: [],
    ownerRequests: [],
  } as unknown as Project;
  const worker = {
    id: "worker-existing-custom",
    ownerId: owner.id,
    clientCreateWorkerId: "existing-custom-id",
    name: "Worker",
    task: "Implement the requested change",
    prompt: "Synthetic Worker prompt",
    presetId: "custom",
    model: "fixture-model",
    threadId: "thread-existing-custom",
    workspaceAccess: "read-only",
    status: "Idle",
    createdAt: "2026-12-25T00:00:00.000Z",
  } as Worker;
  const persistedWorker = {
    id: worker.id,
    ownerId: worker.ownerId,
    clientCreateWorkerId: worker.clientCreateWorkerId,
    name: worker.name,
    task: worker.task,
    message: "Start the work",
    customPresetName: "Custom Worker",
    prompt: worker.prompt,
    presetId: worker.presetId,
    model: worker.model,
    threadId: worker.threadId,
    workspaceAccess: worker.workspaceAccess,
  } as PersistedWorkerV1;
  const host = {
    assertAcceptingRequests: vi.fn(),
    assertProjectLifecycleAllowsMutation: vi.fn(),
    getPersistedWorkerByCreateId: vi.fn(() => persistedWorker),
    getWorkerSnapshot: vi.fn(() => ({ project, owner, worker })),
    getProject: vi.fn(() => project),
    getOwner: vi.fn(() => owner),
    isProtocolOwner: vi.fn(() => false),
  } as unknown as WorkerCreationControllerHost;

  await expect(
    new WorkerCreationController(host).createWorker(project.id, owner.id, {
      clientCreateWorkerId: "existing-custom-id",
      task: "Implement the requested change",
      message: "Start the work",
      custom: "Custom Worker",
      model: "fixture-model",
      systemPrompt: "Synthetic Worker prompt",
      workspaceAccess: "read-only",
    }),
  ).rejects.toThrow("effort is required");
});

test("custom Worker draft preserves inherit-owner when native resolution has no effort", async () => {
  dataDirectory = await mkdtemp(
    join(tmpdir(), "ownerflow-worker-effort-choice-"),
  );
  vi.stubEnv("OWNERFLOW_DATA_DIR", dataDirectory);
  const owner = {
    id: "owner-id-only",
    kind: "owner",
    name: "Owner",
    prompt: "Coordinate work.",
    model: "id-only-model",
    status: "Idle",
    origin: "live",
    conversationId: "owner-id-only-conversation",
    threadId: "thread-owner-id-only",
    worktreeOrigin: "source",
    worktreePath: join(dataDirectory, "owner"),
  } as Agent;
  const project = {
    id: "project-id-only",
    name: "Project",
    repoPath: owner.worktreePath,
    repoRoot: owner.worktreePath,
    gitCommonDir: join(owner.worktreePath!, ".git"),
    baseCommit: "synthetic-head",
    defaultBranch: "main",
    agents: [owner],
    workers: [],
    conversations: [],
    memory: [],
    expandedFolderIds: [],
    ownerRequests: [],
  } as unknown as Project;
  let draftInput:
    | Parameters<
        WorkerCreationControllerHost["createPendingWorkerPresetDraft"]
      >[0]
    | undefined;
  const host = {
    assertAcceptingRequests: vi.fn(),
    assertProjectLifecycleAllowsMutation: vi.fn(),
    getPersistedWorkerByCreateId: vi.fn(() => undefined),
    getWorkerSnapshot: vi.fn(() => undefined),
    getProject: vi.fn(() => project),
    getOwner: vi.fn(() => owner),
    isProtocolOwner: vi.fn(() => true),
    getWorkerPreset: vi.fn(async () => undefined),
    createPendingWorkerPresetDraft: vi.fn(async (input) => {
      draftInput = input;
      return {} as never;
    }),
    resolveWorkerSettings: vi.fn(() => ({ model: "id-only-model" })),
    allocateWorkerName: vi.fn(() => ({ name: "Worker", release: vi.fn() })),
    prepareWorkerArtifactStaging: vi.fn(async () =>
      join(dataDirectory, "staging"),
    ),
    removeWorkerArtifactStaging: vi.fn(async () => undefined),
    prepareWorkerTemporaryDocuments: vi.fn(async () =>
      join(dataDirectory, "temp"),
    ),
    removeWorkerTemporaryDocuments: vi.fn(async () => undefined),
    beginProjectOperation: vi.fn(() => ({
      projectId: project.id,
      promise: Promise.resolve(),
    })),
    finishProjectOperation: vi.fn(),
    acquireWorkerCreationTransport: vi.fn(async () => ({
      isCurrent: () => true,
      prepareMcpBinding: () => undefined,
      startThread: async () => {
        throw new Error("synthetic thread start stopped after draft");
      },
      unsubscribeThread: vi.fn(async () => undefined),
    })),
    persistCreatedWorker: vi.fn(async () => undefined),
    publishCreatedWorker: vi.fn(() => project),
    applyWorkerThreadSnapshot: vi.fn(),
    updateWorkerRuntime: vi.fn(async () => true),
    dispatchWorkerUserMessage: vi.fn(),
    dispatchCreatedWorkerMessage: vi.fn(async () => undefined),
    enqueueWorkerMessageToOwner: vi.fn(async () => undefined),
    refreshProjectGitStatus: vi.fn(async () => project),
    createDeferredPromise: <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      return { promise, resolve, reject };
    },
    now: () => new Date("2026-12-25T00:00:00.000Z"),
    log: vi.fn(async () => undefined),
  } as unknown as WorkerCreationControllerHost;

  await expect(
    new WorkerCreationController(host).createWorker(project.id, owner.id, {
      clientCreateWorkerId: "create-id-only-worker",
      task: "Create an ID-only Worker",
      message: "Start without reasoning metadata",
      custom: "Custom ID-only Worker",
      model: "id-only-model",
      effort: WORKER_PRESET_INHERIT_OWNER,
      systemPrompt: "Synthetic Worker prompt",
      workspaceAccess: "read-only",
    }),
  ).rejects.toThrow("synthetic thread start stopped after draft");

  expect(draftInput?.effort).toBe(WORKER_PRESET_INHERIT_OWNER);
  expect(draftInput?.effortChoice).toBe(WORKER_PRESET_INHERIT_OWNER);
});
