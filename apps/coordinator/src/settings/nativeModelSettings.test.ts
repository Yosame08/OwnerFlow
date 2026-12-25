import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { NativeModelSettingsStore } from "./nativeModelSettings";
import { buildNativeModelCatalog } from "./nativeModelCatalog";

let dataRoot = "";
afterEach(async () => {
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
  dataRoot = "";
});

test("persists exact-ID native overrides and removes a manual model entry", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-model-settings-"));
  const store = new NativeModelSettingsStore(dataRoot);
  await store.load();
  await store.update("__proto__", {
    contextWindowTokens: 96_000,
    outputReserveTokens: 8_000,
    supportedReasoningEfforts: ["low", "high"],
    defaultReasoningEffort: "high",
  });

  expect(store.snapshot()).toMatchObject({
    __proto__: {
      contextWindowTokens: 96_000,
      outputReserveTokens: 8_000,
      supportedReasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
    },
  });
  const written = JSON.parse(
    await readFile(join(dataRoot, "native-models.json"), "utf8"),
  ) as { version: number; overrides: Record<string, unknown> };
  expect(written.version).toBe(1);
  expect(Object.keys(written.overrides)).toEqual(["__proto__"]);
  expect(written.overrides["__proto__"]).toEqual({
    contextWindowTokens: 96_000,
    outputReserveTokens: 8_000,
    supportedReasoningEfforts: ["low", "high"],
    defaultReasoningEffort: "high",
  });

  const restarted = new NativeModelSettingsStore(dataRoot);
  await restarted.load();
  expect(restarted.snapshot()).toEqual(store.snapshot());
  await restarted.update("__proto__", null);
  expect(restarted.snapshot()).toEqual({});
});

test("revalidates invalid settings files and rejects partial budgets", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-model-invalid-"));
  await writeFile(
    join(dataRoot, "native-models.json"),
    JSON.stringify({
      version: 1,
      overrides: { broken: { contextWindowTokens: 100_000 } },
    }),
  );
  const store = new NativeModelSettingsStore(dataRoot);
  await store.load();
  expect(store.error()).toContain(
    "must include contextWindowTokens and outputReserveTokens",
  );
  expect(store.snapshot()).toEqual({});

  await expect(
    store.update("broken", { contextWindowTokens: 100_000 }),
  ).rejects.toThrow("must include contextWindowTokens and outputReserveTokens");
  expect(store.error()).toBeDefined();
});

test("rejects the reserved provider-default value with surrounding whitespace before write", async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "ownerflow-native-model-reserved-"));
  const store = new NativeModelSettingsStore(dataRoot);
  await store.load();

  await expect(
    store.update("manual", {
      supportedReasoningEfforts: [" provider-default "],
    }),
  ).rejects.toThrow(
    "cannot use the reserved provider-default reasoning effort",
  );
  expect(store.snapshot()).toEqual({});
});

test("reads old reserved values without returning them as selectable metadata", async () => {
  dataRoot = await mkdtemp(
    join(tmpdir(), "ownerflow-native-model-legacy-reserved-"),
  );
  await writeFile(
    join(dataRoot, "native-models.json"),
    JSON.stringify({
      version: 1,
      overrides: {
        legacy: {
          supportedReasoningEfforts: [" provider-default "],
          defaultReasoningEffort: " provider-default ",
        },
      },
    }),
  );
  const store = new NativeModelSettingsStore(dataRoot);
  await store.load();
  expect(store.error()).toBeUndefined();
  const catalog = buildNativeModelCatalog({}, [], store.snapshot());
  expect(catalog.models).toEqual([
    expect.objectContaining({
      model: "legacy",
      supportedReasoningEfforts: [],
      defaultReasoningEffort: "",
    }),
  ]);
  expect(catalog.nativeSettings?.overrides.legacy).toEqual({
    supportedReasoningEfforts: [],
  });
});
