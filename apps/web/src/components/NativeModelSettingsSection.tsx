import { useId, useState } from "react";
import { SettingsCollapsibleSection } from "./SettingsCollapsibleSection";
import type {
  ModelCatalogState,
  NativeModelOverride,
  UpdateNativeModelRequest,
} from "../domain";

interface NativeModelSettingsSectionProps {
  models: ModelCatalogState;
  onRefresh: () => Promise<ModelCatalogState>;
  onSave: (request: UpdateNativeModelRequest) => Promise<ModelCatalogState>;
}

interface OverrideDraft {
  contextWindowTokens: string;
  outputReserveTokens: string;
  supportedReasoningEfforts: string;
  defaultReasoningEffort: string;
}

const emptyDraft: OverrideDraft = {
  contextWindowTokens: "",
  outputReserveTokens: "",
  supportedReasoningEfforts: "",
  defaultReasoningEffort: "",
};

function draftFor(override?: NativeModelOverride): OverrideDraft {
  return {
    contextWindowTokens: override?.contextWindowTokens?.toString() ?? "",
    outputReserveTokens: override?.outputReserveTokens?.toString() ?? "",
    supportedReasoningEfforts:
      override?.supportedReasoningEfforts?.join("\n") ?? "",
    defaultReasoningEffort: override?.defaultReasoningEffort ?? "",
  };
}

function modelFor(models: ModelCatalogState, modelId: string) {
  return models.models.find(
    (model) => model.model === modelId || model.id === modelId,
  );
}

function tokenValue(value: number | undefined): string {
  return value === undefined ? "Unknown" : value.toLocaleString();
}

function parseOptionalTokenValue(
  value: string,
  minimum = 1,
): { value?: number; error?: string } {
  if (!value.trim()) return {};
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    return {
      error:
        minimum === 0
          ? "Output reserve must be a whole number of tokens from 0 upward."
          : "Context window must be a positive whole number of tokens.",
    };
  }
  return { value: parsed };
}

export function NativeModelSettingsSection({
  models,
  onRefresh,
  onSave,
}: NativeModelSettingsSectionProps) {
  const modelListId = useId();
  const [modelId, setModelId] = useState("");
  const [draft, setDraft] = useState<OverrideDraft>(emptyDraft);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const overrides = models.nativeSettings?.overrides ?? {};
  const selectedModel = modelFor(models, modelId);
  const hasOverride = Object.hasOwn(overrides, modelId);
  const busy = refreshing || saving;

  const selectModel = (value: string) => {
    setModelId(value);
    setDraft(draftFor(overrides[value]));
    setError(null);
  };

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "Native model refresh failed.",
      );
    } finally {
      setRefreshing(false);
    }
  };

  const save = async (settings: NativeModelOverride | null) => {
    if (!modelId) {
      setError("Enter a model ID first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await onSave({ model: modelId, settings });
      setDraft(draftFor(updated.nativeSettings?.overrides[modelId]));
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Native model settings could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async () => {
    const contextWindow = parseOptionalTokenValue(draft.contextWindowTokens);
    const outputReserve = parseOptionalTokenValue(draft.outputReserveTokens, 0);
    const validationError = contextWindow.error ?? outputReserve.error;
    if (validationError) {
      setError(validationError);
      return;
    }
    if (
      (contextWindow.value === undefined) !==
      (outputReserve.value === undefined)
    ) {
      setError(
        "Enter both budget values, or leave both blank. Output reserve may be 0.",
      );
      return;
    }
    if (
      contextWindow.value !== undefined &&
      outputReserve.value !== undefined &&
      outputReserve.value >= contextWindow.value
    ) {
      setError("Output reserve must be less than the context window.");
      return;
    }

    const supportedReasoningEfforts = draft.supportedReasoningEfforts
      .split(/\r?\n/)
      .map((effort) => effort.trim())
      .filter(Boolean);
    const defaultReasoningEffort = draft.defaultReasoningEffort.trim();
    const effectiveReasoningEfforts = supportedReasoningEfforts.length
      ? supportedReasoningEfforts
      : (selectedModel?.supportedReasoningEfforts.map(
          (effort) => effort.reasoningEffort,
        ) ?? []);
    if (
      defaultReasoningEffort &&
      !effectiveReasoningEfforts.includes(defaultReasoningEffort)
    ) {
      setError(
        "Default reasoning effort must be one of the supported efforts.",
      );
      return;
    }
    await save({
      ...(contextWindow.value === undefined
        ? {}
        : { contextWindowTokens: contextWindow.value }),
      ...(outputReserve.value === undefined
        ? {}
        : { outputReserveTokens: outputReserve.value }),
      ...(supportedReasoningEfforts.length === 0
        ? {}
        : { supportedReasoningEfforts }),
      ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    });
  };

  const modelIds = Array.from(
    new Set([
      ...models.models.map((model) => model.model),
      ...Object.keys(overrides),
    ]),
  );
  const discoveryError = models.nativeSettings?.discoveryError;
  const status = discoveryError
    ? "error"
    : models.status === "error"
      ? "error"
      : models.status;

  return (
    <SettingsCollapsibleSection title="Native Models" status={status}>
      <div className="settings-native-models">
        {discoveryError ? (
          <p className="settings-banner settings-banner--error" role="alert">
            {discoveryError}
          </p>
        ) : null}
        <button
          type="button"
          className="command-button"
          onClick={() => void refresh()}
          disabled={busy}
        >
          {refreshing ? "Refreshing models..." : "Refresh native models"}
        </button>
        <label className="dialog__field" htmlFor={modelListId}>
          <span>Model ID</span>
          <input
            id={modelListId}
            className="text-field"
            list={`${modelListId}-options`}
            value={modelId}
            onChange={(event) => selectModel(event.target.value)}
            disabled={busy}
          />
          <datalist id={`${modelListId}-options`}>
            {modelIds.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        </label>

        <dl className="settings-record-list">
          <div className="settings-record">
            <dt>Effective context window</dt>
            <dd>{tokenValue(selectedModel?.contextWindowTokens)}</dd>
          </div>
          <div className="settings-record">
            <dt>Effective output reserve</dt>
            <dd>{tokenValue(selectedModel?.outputReserveTokens)}</dd>
          </div>
          <div className="settings-record">
            <dt>Effective reasoning efforts</dt>
            <dd>
              {selectedModel?.supportedReasoningEfforts.length
                ? selectedModel.supportedReasoningEfforts
                    .map((effort) => effort.reasoningEffort)
                    .join(", ")
                : "Provider default"}
            </dd>
          </div>
          <div className="settings-record">
            <dt>Effective default reasoning effort</dt>
            <dd>
              {selectedModel?.defaultReasoningEffort || "Provider default"}
            </dd>
          </div>
        </dl>

        <label className="dialog__field">
          <span>Context window (tokens)</span>
          <input
            className="text-field"
            type="number"
            min="1"
            step="1"
            value={draft.contextWindowTokens}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                contextWindowTokens: event.target.value,
              }))
            }
            disabled={busy}
          />
        </label>
        <label className="dialog__field">
          <span>Output reserve (tokens)</span>
          <input
            className="text-field"
            aria-label="Output reserve (tokens)"
            type="number"
            min="0"
            step="1"
            value={draft.outputReserveTokens}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                outputReserveTokens: event.target.value,
              }))
            }
            disabled={busy}
          />
          <small className="dialog__hint">
            Set this with the context window, or leave both blank. Zero is
            allowed.
          </small>
        </label>
        <label className="dialog__field">
          <span>Supported reasoning efforts</span>
          <textarea
            className="text-field"
            aria-label="Supported reasoning efforts"
            value={draft.supportedReasoningEfforts}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                supportedReasoningEfforts: event.target.value,
              }))
            }
            disabled={busy}
          />
          <small className="dialog__hint">Enter one effort per line.</small>
        </label>
        <label className="dialog__field">
          <span>Default reasoning effort</span>
          <input
            className="text-field"
            value={draft.defaultReasoningEffort}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                defaultReasoningEffort: event.target.value,
              }))
            }
            disabled={busy}
          />
        </label>
        {error ? (
          <p className="dialog__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="settings-native-models__actions">
          <button
            type="button"
            className="command-button command-button--primary"
            onClick={() => void saveDraft()}
            disabled={busy}
          >
            {saving ? "Saving model..." : "Save model settings"}
          </button>
          <button
            type="button"
            className="command-button"
            onClick={() => void save(null)}
            disabled={busy || !hasOverride}
          >
            Clear saved override
          </button>
        </div>
      </div>
    </SettingsCollapsibleSection>
  );
}
