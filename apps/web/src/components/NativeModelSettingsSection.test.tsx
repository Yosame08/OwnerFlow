import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import type { ModelCatalogState, UpdateNativeModelRequest } from "../domain";
import { NativeModelSettingsSection } from "./NativeModelSettingsSection";

const emptyCatalog: ModelCatalogState = {
  status: "ready",
  models: [],
  nativeSettings: { overrides: {} },
};

test("saves and removes a manual ID-only model entry", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  function Harness() {
    const [models, setModels] = useState(emptyCatalog);
    return (
      <NativeModelSettingsSection
        models={models}
        onRefresh={vi.fn(async () => models)}
        onSave={async (request: UpdateNativeModelRequest) => {
          onSave(request);
          const next = {
            ...emptyCatalog,
            nativeSettings: {
              overrides: request.settings
                ? { [request.model]: request.settings }
                : {},
            },
          };
          setModels(next);
          return next;
        }}
      />
    );
  }
  render(<Harness />);

  await user.type(screen.getByLabelText("Model ID"), "vendor/model-x");
  await user.click(screen.getByRole("button", { name: "Save model settings" }));

  expect(onSave).toHaveBeenNthCalledWith(1, {
    model: "vendor/model-x",
    settings: {},
  });
  expect(
    screen.getByRole("button", { name: "Clear saved override" }),
  ).toBeEnabled();

  await user.click(
    screen.getByRole("button", { name: "Clear saved override" }),
  );
  expect(onSave).toHaveBeenNthCalledWith(2, {
    model: "vendor/model-x",
    settings: null,
  });
});

test("requires a complete budget pair and permits a zero output reserve", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(async () => emptyCatalog);
  render(
    <NativeModelSettingsSection
      models={emptyCatalog}
      onRefresh={vi.fn(async () => emptyCatalog)}
      onSave={onSave}
    />,
  );

  await user.type(screen.getByLabelText("Model ID"), "manual-model");
  await user.type(screen.getByLabelText("Context window (tokens)"), "100");
  await user.click(screen.getByRole("button", { name: "Save model settings" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter both budget values, or leave both blank.",
  );
  expect(onSave).not.toHaveBeenCalled();

  await user.type(screen.getByLabelText("Output reserve (tokens)"), "0");
  await user.click(screen.getByRole("button", { name: "Save model settings" }));
  expect(onSave).toHaveBeenCalledWith({
    model: "manual-model",
    settings: { contextWindowTokens: 100, outputReserveTokens: 0 },
  });
});

test("rejects a reserve equal to capacity", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(async () => emptyCatalog);
  render(
    <NativeModelSettingsSection
      models={emptyCatalog}
      onRefresh={vi.fn(async () => emptyCatalog)}
      onSave={onSave}
    />,
  );

  await user.type(screen.getByLabelText("Model ID"), "manual-model");
  await user.type(screen.getByLabelText("Context window (tokens)"), "100");
  await user.type(screen.getByLabelText("Output reserve (tokens)"), "100");
  await user.click(screen.getByRole("button", { name: "Save model settings" }));

  expect(screen.getByRole("alert")).toHaveTextContent(
    "Output reserve must be less than the context window.",
  );
  expect(onSave).not.toHaveBeenCalled();
});

test("saves reasoning settings without requiring JSON input", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(async () => emptyCatalog);
  render(
    <NativeModelSettingsSection
      models={emptyCatalog}
      onRefresh={vi.fn(async () => emptyCatalog)}
      onSave={onSave}
    />,
  );

  await user.type(screen.getByLabelText("Model ID"), "manual-model");
  await user.type(
    screen.getByLabelText("Supported reasoning efforts"),
    "low{Enter}high",
  );
  await user.type(screen.getByLabelText("Default reasoning effort"), "high");
  await user.click(screen.getByRole("button", { name: "Save model settings" }));

  expect(onSave).toHaveBeenCalledWith({
    model: "manual-model",
    settings: {
      supportedReasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
    },
  });
});

test("reports refresh and save errors", async () => {
  const user = userEvent.setup();
  const onRefresh = vi.fn().mockRejectedValue(new Error("Refresh failed"));
  const onSave = vi.fn().mockRejectedValue(new Error("Save failed"));
  render(
    <NativeModelSettingsSection
      models={emptyCatalog}
      onRefresh={onRefresh}
      onSave={onSave}
    />,
  );

  await user.click(
    screen.getByRole("button", { name: "Refresh native models" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Refresh failed");
  await user.type(screen.getByLabelText("Model ID"), "manual-model");
  await user.click(screen.getByRole("button", { name: "Save model settings" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Save failed");
});

test("shows unknown capacity and provider default for an ID-only model", async () => {
  const user = userEvent.setup();
  const models: ModelCatalogState = {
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
  render(
    <NativeModelSettingsSection
      models={models}
      onRefresh={vi.fn(async () => models)}
      onSave={vi.fn(async () => models)}
    />,
  );

  await user.type(screen.getByLabelText("Model ID"), "native-id-only");
  expect(screen.getAllByText("Unknown")).toHaveLength(2);
  expect(screen.getAllByText("Provider default")).toHaveLength(2);
});
