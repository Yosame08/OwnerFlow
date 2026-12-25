import { describe, expect, test } from "vitest";
import type { ModelCatalogState } from "./domain";
import {
  resolveEffortSelection,
  getDefaultModel,
  getModelSelectOptions,
  resolveModelSelection,
} from "./modelCatalog";

function createCatalog(): ModelCatalogState {
  return {
    status: "ready",
    models: [
      {
        id: "hidden-default",
        model: "gpt-hidden",
        displayName: "Hidden Model",
        description: "Internal model",
        hidden: true,
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [],
      },
      {
        id: "visible-model",
        model: "gpt-visible",
        displayName: "Visible Model",
        description: "User model",
        hidden: false,
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [],
      },
    ],
  };
}

describe("model catalog presentation", () => {
  test("chooses a visible model when the provider marks a hidden model as default", () => {
    expect(getDefaultModel(createCatalog())?.model).toBe("gpt-visible");
  });

  test("does not expose hidden models in the selection options", () => {
    expect(getModelSelectOptions(createCatalog(), undefined)).toEqual([
      { value: "", label: "No model", disabled: true },
      { value: "gpt-visible", label: "Visible Model" },
    ]);
  });

  test("does not replace an Owner with no saved model by the catalog default", () => {
    expect(resolveModelSelection(createCatalog(), undefined)).toEqual({
      value: "",
      label: "No model",
      available: false,
    });
  });

  test("keeps a hidden persisted model visible only as a disabled current value", () => {
    expect(resolveModelSelection(createCatalog(), "gpt-hidden")).toEqual({
      value: "gpt-hidden",
      label: "Hidden Model (Hidden)",
      available: false,
    });
    expect(getModelSelectOptions(createCatalog(), "gpt-hidden")).toEqual([
      {
        value: "gpt-hidden",
        label: "Hidden Model (Hidden)",
        disabled: true,
      },
      { value: "gpt-visible", label: "Visible Model" },
    ]);
  });

  test("treats an ID-only model as selectable with the provider default", () => {
    const catalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "native-id-only",
          model: "native-id-only",
          displayName: "native-id-only",
          description: "",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        },
      ],
      nativeSettings: { overrides: {} },
    };

    expect(
      resolveEffortSelection(catalog, "native-id-only", undefined),
    ).toEqual({
      value: "",
      label: "Provider default",
      description: "The provider chooses the reasoning effort.",
      available: true,
    });
  });

  test("keeps the App Server no-effort behavior when native settings are absent", () => {
    const catalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "server-model",
          model: "server-model",
          displayName: "server-model",
          description: "",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        },
      ],
    };

    expect(resolveEffortSelection(catalog, "server-model", undefined)).toEqual({
      value: "",
      label: "No effort",
      description: "The selected model has no available effort option.",
      available: false,
    });
  });

  test("can keep a native caller on the existing no-effort path", () => {
    const catalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "native-id-only",
          model: "native-id-only",
          displayName: "native-id-only",
          description: "",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        },
      ],
      nativeSettings: { overrides: {} },
    };

    expect(
      resolveEffortSelection(catalog, "native-id-only", undefined, false),
    ).toEqual({
      value: "",
      label: "No effort",
      description: "The selected model has no available effort option.",
      available: false,
    });
  });

  test("can keep a native caller on the existing no-effort path", () => {
    const catalog: ModelCatalogState = {
      status: "ready",
      models: [
        {
          id: "native-id-only",
          model: "native-id-only",
          displayName: "native-id-only",
          description: "",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "",
          supportedReasoningEfforts: [],
        },
      ],
      nativeSettings: { overrides: {} },
    };

    expect(
      resolveEffortSelection(catalog, "native-id-only", undefined, false),
    ).toEqual({
      value: "",
      label: "No effort",
      description: "The selected model has no available effort option.",
      available: false,
    });
  });
});
