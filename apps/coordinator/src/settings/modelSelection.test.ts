import {
  PROVIDER_DEFAULT_EFFORT,
  WORKER_PRESET_INHERIT_OWNER,
  type Agent,
  type ModelCatalogState,
  type WorkerPresetFields,
} from "@ownerflow/shared";
import { describe, expect, test } from "vitest";
import {
  assertWorkerPresetSettings,
  sameModelCatalog,
  resolveUpdatedOwnerSettings,
  resolveWorkerCreationSettings,
} from "./modelSelection";

const owner: Agent = {
  id: "owner-1",
  kind: "owner",
  name: "Owner",
  prompt: "",
  model: "source-model",
  effort: "high",
  status: "Idle",
  origin: "live",
  conversationId: "conversation-1",
};

const catalog: ModelCatalogState = {
  status: "ready",
  models: [
    {
      id: "target-model",
      model: "target-model",
      displayName: "Target Model",
      description: "",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [
        { reasoningEffort: "low", description: "Fast" },
        { reasoningEffort: "medium", description: "Balanced" },
        { reasoningEffort: "high", description: "Deep" },
      ],
    },
  ],
};

describe("resolveUpdatedOwnerSettings", () => {
  test("selects the first supported effort when the current effort is unavailable", () => {
    expect(
      resolveUpdatedOwnerSettings(catalog, owner, "target-model", "extreme"),
    ).toEqual({ model: "target-model", effort: "low" });
  });

  test("preserves the current effort when the target model supports it", () => {
    expect(
      resolveUpdatedOwnerSettings(catalog, owner, "target-model", "high"),
    ).toEqual({ model: "target-model", effort: "high" });
  });
});

describe("native Worker effort selection", () => {
  const fields: WorkerPresetFields = {
    name: "ID only Worker",
    model: "id-only-model",
    effort: PROVIDER_DEFAULT_EFFORT,
    prompt: "Synthetic prompt",
    workspaceAccess: "read-only",
  };
  const idOnlyCatalog: ModelCatalogState = {
    status: "ready",
    models: [
      {
        id: "id-only-model",
        model: "id-only-model",
        displayName: "id-only-model",
        description: "",
        hidden: false,
        isDefault: false,
        defaultReasoningEffort: "",
        supportedReasoningEfforts: [],
      },
    ],
    nativeSettings: { overrides: {} },
  };

  test("uses a configured native default for an unselected custom Worker effort", () => {
    const nativeCatalog: ModelCatalogState = {
      ...catalog,
      nativeSettings: { overrides: {} },
    };
    expect(
      resolveWorkerCreationSettings(nativeCatalog, owner, "target-model", ""),
    ).toEqual({ model: "target-model", effort: "medium" });
  });

  test("omits effort for ID-only and inherited Owner-default choices", () => {
    const noEffortOwner: Agent = {
      ...owner,
      model: "id-only-model",
      effort: undefined,
    };
    expect(
      resolveWorkerCreationSettings(
        idOnlyCatalog,
        noEffortOwner,
        "id-only-model",
        "",
      ),
    ).toEqual({ model: "id-only-model" });
    expect(
      resolveWorkerCreationSettings(
        idOnlyCatalog,
        noEffortOwner,
        WORKER_PRESET_INHERIT_OWNER,
        WORKER_PRESET_INHERIT_OWNER,
      ),
    ).toEqual({ model: "id-only-model" });

    const nativeListWithoutDefault: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "listed-model",
          model: "listed-model",
          displayName: "listed-model",
          description: "",
          hidden: false,
          isDefault: false,
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [
            { reasoningEffort: "high", description: "" },
          ],
        },
      ],
      nativeSettings: { overrides: {} },
    };
    expect(
      resolveWorkerCreationSettings(
        nativeListWithoutDefault,
        { ...noEffortOwner, model: "listed-model" },
        "listed-model",
        WORKER_PRESET_INHERIT_OWNER,
      ),
    ).toEqual({ model: "listed-model" });
  });

  test("accepts provider-default only for native presets", () => {
    expect(() =>
      assertWorkerPresetSettings(idOnlyCatalog, fields),
    ).not.toThrow();
    expect(() =>
      assertWorkerPresetSettings(catalog, { ...fields, model: "target-model" }),
    ).toThrow("Provider default effort is unavailable");
  });

  test("keeps App Server custom Worker effort required", () => {
    expect(() =>
      resolveWorkerCreationSettings(catalog, owner, "target-model", ""),
    ).toThrow("Reasoning effort is required for the selected model");
  });

  test("detects native budget and override changes for state publication", () => {
    const before: ModelCatalogState = {
      ...idOnlyCatalog,
      models: [
        {
          ...idOnlyCatalog.models[0]!,
          contextWindowTokens: 64_000,
          outputReserveTokens: 4_000,
        },
      ],
      nativeSettings: {
        overrides: {
          "id-only-model": {
            contextWindowTokens: 64_000,
            outputReserveTokens: 4_000,
          },
        },
      },
    };
    const after: ModelCatalogState = {
      ...before,
      models: [
        {
          ...before.models[0]!,
          contextWindowTokens: 96_000,
          outputReserveTokens: 8_000,
        },
      ],
      nativeSettings: {
        overrides: {
          "id-only-model": {
            contextWindowTokens: 96_000,
            outputReserveTokens: 8_000,
          },
        },
      },
    };
    expect(sameModelCatalog(before, after)).toBe(false);
  });
});
