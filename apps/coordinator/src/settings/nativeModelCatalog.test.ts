import type { Agent } from "@ownerflow/shared";
import { describe, expect, test } from "vitest";
import {
  resolveCreateOwnerSettings,
  resolveUpdatedOwnerSettings,
} from "./modelSelection";
import {
  buildNativeModelCatalog,
  validateNativeModelOverride,
} from "./nativeModelCatalog";
import {
  parseProtocolModelCapabilities,
  resolveProtocolModelCapabilities,
  type ProtocolModelCapabilityMap,
} from "./protocolModelCapabilities";

const capabilities: ProtocolModelCapabilityMap = {
  "native-fixture-a": {
    contextWindowTokens: 96_000,
    outputReserveTokens: 8_000,
    supportedReasoningEfforts: ["low", "high"],
    defaultReasoningEffort: "high",
  },
  "native-fixture-b": {
    contextWindowTokens: 48_000,
    outputReserveTokens: 4_000,
    supportedReasoningEfforts: ["medium"],
    defaultReasoningEffort: "medium",
  },
};

const owner: Agent = {
  id: "owner-1",
  kind: "owner",
  name: "Owner",
  prompt: "",
  model: "native-fixture-a",
  effort: "low",
  status: "Idle",
  origin: "live",
  conversationId: "conversation-1",
};

describe("buildNativeModelCatalog", () => {
  test("uses the configured model ID verbatim when building the catalog and resolving its budget", () => {
    const model = "__proto__";
    const raw = JSON.stringify({ [model]: capabilities["native-fixture-a"] });
    const parsed = parseProtocolModelCapabilities(raw);
    expect(buildNativeModelCatalog(parsed)).toMatchObject({
      status: "ready",
      models: [{ model, defaultReasoningEffort: "high" }],
    });
    expect(resolveProtocolModelCapabilities(raw, model)).toMatchObject({
      contextWindowTokens: 96_000,
      outputReserveTokens: 8_000,
    });
  });

  test("maps synthetic model IDs and efforts to selectable catalog entries", () => {
    const catalog = buildNativeModelCatalog(capabilities);

    expect(catalog).toEqual({
      status: "ready",
      models: [
        {
          id: "native-fixture-a",
          model: "native-fixture-a",
          displayName: "native-fixture-a",
          description: "",
          hidden: false,
          isDefault: false,
          defaultReasoningEffort: "high",
          contextWindowTokens: 96_000,
          outputReserveTokens: 8_000,
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
        },
        {
          id: "native-fixture-b",
          model: "native-fixture-b",
          displayName: "native-fixture-b",
          description: "",
          hidden: false,
          isDefault: false,
          defaultReasoningEffort: "medium",
          contextWindowTokens: 48_000,
          outputReserveTokens: 4_000,
          supportedReasoningEfforts: [
            { reasoningEffort: "medium", description: "" },
          ],
        },
      ],
      nativeSettings: { overrides: {} },
    });
    expect(catalog.status).toBe("ready");
    if (catalog.status !== "ready") return;
    expect(catalog.models[0]?.contextWindowTokens).toBe(96_000);
    expect(catalog.models[0]?.outputReserveTokens).toBe(8_000);
  });

  test("existing owner selection consumes the native catalog unchanged", () => {
    const catalog = buildNativeModelCatalog(capabilities);

    expect(
      resolveCreateOwnerSettings(catalog, "native-fixture-a", undefined),
    ).toEqual({
      model: "native-fixture-a",
      effort: "high",
    });
    expect(
      resolveUpdatedOwnerSettings(catalog, owner, "native-fixture-a", "low"),
    ).toEqual({ model: "native-fixture-a", effort: "low" });
  });

  test("allows budget-only capabilities without inventing reasoning metadata", () => {
    const capabilities = {
      "native-fixture": {
        contextWindowTokens: 10_000,
        outputReserveTokens: 1_000,
      },
    };

    expect(buildNativeModelCatalog(capabilities)).toMatchObject({
      status: "ready",
      models: [
        {
          model: "native-fixture",
          contextWindowTokens: 10_000,
          outputReserveTokens: 1_000,
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        },
      ],
    });
  });

  test("returns a locatable error when the configured default is unsupported", () => {
    const invalid: ProtocolModelCapabilityMap = {
      "native-fixture": {
        contextWindowTokens: 10_000,
        outputReserveTokens: 1_000,
        supportedReasoningEfforts: ["low"],
        defaultReasoningEffort: "high",
      },
    };

    const parsed = parseProtocolModelCapabilities(JSON.stringify(invalid));
    expect(buildNativeModelCatalog(parsed)).toMatchObject({
      status: "error",
      models: [],
      error:
        "Native model catalog entry for model native-fixture requires a supported defaultReasoningEffort",
    });
  });

  test("keeps listed efforts selectable without guessing a default", () => {
    const partial = {
      "native-fixture": {
        contextWindowTokens: 10_000,
        outputReserveTokens: 1_000,
        supportedReasoningEfforts: ["low"],
      },
    };

    expect(buildNativeModelCatalog(partial)).toMatchObject({
      status: "ready",
      models: [
        {
          model: "native-fixture",
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
          ],
        },
      ],
    });
  });

  test("returns an empty catalog for an empty capability map", () => {
    expect(buildNativeModelCatalog({})).toEqual({
      status: "empty",
      models: [],
      nativeSettings: { overrides: {} },
    });
  });

  test("merges ID-only discovery with environment and user settings by exact ID", () => {
    const catalog = buildNativeModelCatalog(
      capabilities,
      ["native-fixture-a", "remote-only"],
      {
        "native-fixture-a": {
          contextWindowTokens: 80_000,
          outputReserveTokens: 4_000,
          supportedReasoningEfforts: ["low"],
          defaultReasoningEffort: "low",
        },
        manual: {},
      },
    );

    expect(catalog.status).toBe("ready");
    expect(catalog.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          model: "native-fixture-a",
          contextWindowTokens: 80_000,
          outputReserveTokens: 4_000,
          defaultReasoningEffort: "low",
        }),
        expect.objectContaining({
          model: "remote-only",
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        }),
        expect.objectContaining({
          model: "manual",
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        }),
      ]),
    );
  });

  test("rejects a partial or invalid manual budget before it can be saved", () => {
    expect(() =>
      validateNativeModelOverride("manual", { contextWindowTokens: 100_000 }),
    ).toThrow("must include contextWindowTokens and outputReserveTokens");
    expect(() =>
      validateNativeModelOverride("manual", {
        contextWindowTokens: 10_000,
        outputReserveTokens: 10_000,
      }),
    ).toThrow("0 <= outputReserveTokens < contextWindowTokens");
  });

  test("does not expose a legacy provider-default sentinel as provider metadata", () => {
    const catalog = buildNativeModelCatalog(
      {
        legacy: {
          contextWindowTokens: 64_000,
          outputReserveTokens: 4_000,
          supportedReasoningEfforts: [" provider-default ", "high"],
          defaultReasoningEffort: " provider-default ",
        },
      },
      [],
      {
        legacy: {
          supportedReasoningEfforts: [" provider-default "],
          defaultReasoningEffort: " provider-default ",
        },
      },
    );
    expect(catalog.models).toEqual([
      expect.objectContaining({
        model: "legacy",
        defaultReasoningEffort: "",
        supportedReasoningEfforts: [],
      }),
    ]);
    expect(catalog.nativeSettings?.overrides.legacy).toEqual({
      supportedReasoningEfforts: [],
    });
  });

  test("rejects hand-entered provider-default values before persistence", () => {
    expect(() =>
      validateNativeModelOverride("manual", {
        supportedReasoningEfforts: [" provider-default "],
      }),
    ).toThrow("cannot use the reserved provider-default reasoning effort");
    expect(() =>
      validateNativeModelOverride("manual", {
        supportedReasoningEfforts: ["high"],
        defaultReasoningEffort: " provider-default ",
      }),
    ).toThrow(
      "cannot use the reserved provider-default default reasoning effort",
    );
  });
});
