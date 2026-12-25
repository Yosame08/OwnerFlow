import type {
  ModelCatalogModel,
  ModelCatalogState,
  NativeModelOverride,
} from "@ownerflow/shared";
import { PROVIDER_DEFAULT_EFFORT } from "@ownerflow/shared";
import type { ProtocolModelCapabilityMap } from "./protocolModelCapabilities";

export class NativeModelCatalogValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeModelCatalogValidationError";
  }
}

export function resolveNativeModelBudget(
  input: {
    contextWindowTokens?: number;
    outputReserveTokens?: number;
  },
  model: string,
): { contextWindowTokens: number; outputReserveTokens: number } | undefined {
  const { contextWindowTokens, outputReserveTokens } = input;
  if (contextWindowTokens === undefined && outputReserveTokens === undefined) {
    return undefined;
  }
  if (contextWindowTokens === undefined || outputReserveTokens === undefined) {
    throw new NativeModelCatalogValidationError(
      `budget for model ${model} must include contextWindowTokens and outputReserveTokens`,
    );
  }
  if (
    !Number.isSafeInteger(contextWindowTokens) ||
    contextWindowTokens < 1 ||
    !Number.isSafeInteger(outputReserveTokens) ||
    outputReserveTokens < 0 ||
    outputReserveTokens >= contextWindowTokens
  ) {
    throw new NativeModelCatalogValidationError(
      `budget for model ${model} must satisfy 0 <= outputReserveTokens < contextWindowTokens with safe integer values`,
    );
  }
  return { contextWindowTokens, outputReserveTokens };
}

function catalogError(
  message: string,
  overrides: Record<string, NativeModelOverride>,
  discoveryError?: string,
): ModelCatalogState {
  return {
    status: "error",
    models: [],
    error: `Native model catalog ${message}`,
    nativeSettings: {
      overrides: cloneOverrides(overrides),
      ...(discoveryError ? { discoveryError } : {}),
    },
  };
}

function cloneOverrides(
  overrides: Record<string, NativeModelOverride>,
): Record<string, NativeModelOverride> {
  const result: Record<string, NativeModelOverride> = Object.create(null);
  for (const [model, settings] of Object.entries(overrides)) {
    result[model] = {
      ...(settings.contextWindowTokens === undefined
        ? {}
        : { contextWindowTokens: settings.contextWindowTokens }),
      ...(settings.outputReserveTokens === undefined
        ? {}
        : { outputReserveTokens: settings.outputReserveTokens }),
      ...(settings.supportedReasoningEfforts === undefined
        ? {}
        : {
            supportedReasoningEfforts:
              settings.supportedReasoningEfforts.filter(
                (effort) => effort.trim() !== PROVIDER_DEFAULT_EFFORT,
              ),
          }),
      ...(settings.defaultReasoningEffort === undefined ||
      settings.defaultReasoningEffort.trim() === PROVIDER_DEFAULT_EFFORT
        ? {}
        : { defaultReasoningEffort: settings.defaultReasoningEffort }),
    };
  }
  return result;
}

function validateModelId(model: string): void {
  if (!model.trim()) {
    throw new NativeModelCatalogValidationError("contains an empty model ID");
  }
}

export function validateNativeModelOverride(
  model: string,
  value: unknown,
  allowLegacyProviderDefault = false,
): NativeModelOverride {
  validateModelId(model);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} must be an object`,
    );
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set([
    "contextWindowTokens",
    "outputReserveTokens",
    "supportedReasoningEfforts",
    "defaultReasoningEffort",
  ]);
  const unknownField = Object.keys(record).find((field) => !allowed.has(field));
  if (unknownField) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} contains unsupported field ${unknownField}`,
    );
  }

  const contextWindowTokens = record.contextWindowTokens;
  const outputReserveTokens = record.outputReserveTokens;
  const budget = resolveNativeModelBudget(
    {
      ...(contextWindowTokens === undefined
        ? {}
        : { contextWindowTokens: contextWindowTokens as number }),
      ...(outputReserveTokens === undefined
        ? {}
        : { outputReserveTokens: outputReserveTokens as number }),
    },
    model,
  );

  const supportedReasoningEfforts = record.supportedReasoningEfforts;
  if (
    supportedReasoningEfforts !== undefined &&
    (!Array.isArray(supportedReasoningEfforts) ||
      supportedReasoningEfforts.some(
        (effort) => typeof effort !== "string" || !effort.trim(),
      ))
  ) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} supportedReasoningEfforts must be an array of non-empty strings`,
    );
  }
  if (
    !allowLegacyProviderDefault &&
    supportedReasoningEfforts?.some(
      (effort) => effort.trim() === PROVIDER_DEFAULT_EFFORT,
    )
  ) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} cannot use the reserved provider-default reasoning effort`,
    );
  }
  const defaultReasoningEffort = record.defaultReasoningEffort;
  if (
    defaultReasoningEffort !== undefined &&
    (typeof defaultReasoningEffort !== "string" ||
      !defaultReasoningEffort.trim())
  ) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} defaultReasoningEffort must be a non-empty string`,
    );
  }
  if (
    !allowLegacyProviderDefault &&
    typeof defaultReasoningEffort === "string" &&
    defaultReasoningEffort.trim() === PROVIDER_DEFAULT_EFFORT
  ) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} cannot use the reserved provider-default default reasoning effort`,
    );
  }
  if (
    defaultReasoningEffort !== undefined &&
    typeof defaultReasoningEffort === "string" &&
    defaultReasoningEffort.trim() !== PROVIDER_DEFAULT_EFFORT &&
    supportedReasoningEfforts !== undefined &&
    !supportedReasoningEfforts.includes(defaultReasoningEffort)
  ) {
    throw new NativeModelCatalogValidationError(
      `override for model ${model} defaultReasoningEffort must be supported`,
    );
  }

  return {
    ...(budget === undefined
      ? {}
      : {
          contextWindowTokens: budget.contextWindowTokens,
          outputReserveTokens: budget.outputReserveTokens,
        }),
    ...(supportedReasoningEfforts === undefined
      ? {}
      : { supportedReasoningEfforts: [...supportedReasoningEfforts] }),
    ...(defaultReasoningEffort === undefined ? {} : { defaultReasoningEffort }),
  };
}

function baseReasoning(
  model: string,
  capability: ProtocolModelCapabilityMap[string] | undefined,
): { efforts: string[]; defaultEffort: string } {
  const rawEfforts = capability?.supportedReasoningEfforts;
  if (
    rawEfforts !== undefined &&
    (!Array.isArray(rawEfforts) ||
      rawEfforts.some((effort) => typeof effort !== "string" || !effort.trim()))
  ) {
    throw new NativeModelCatalogValidationError(
      `entry for model ${model} requires supportedReasoningEfforts to contain non-empty strings`,
    );
  }
  const efforts =
    rawEfforts === undefined
      ? []
      : rawEfforts.filter(
          (effort) => effort.trim() !== PROVIDER_DEFAULT_EFFORT,
        );
  const rawDefault = capability?.defaultReasoningEffort;
  if (rawDefault !== undefined && typeof rawDefault !== "string") {
    throw new NativeModelCatalogValidationError(
      `entry for model ${model} requires a string defaultReasoningEffort`,
    );
  }
  if (
    rawDefault !== undefined &&
    rawDefault.trim() !== PROVIDER_DEFAULT_EFFORT &&
    !efforts.includes(rawDefault)
  ) {
    throw new NativeModelCatalogValidationError(
      `entry for model ${model} requires a supported defaultReasoningEffort`,
    );
  }
  return {
    efforts,
    defaultEffort:
      typeof rawDefault === "string" &&
      rawDefault.trim() !== PROVIDER_DEFAULT_EFFORT
        ? rawDefault
        : "",
  };
}

/**
 * Merges one cached list with the configured and persisted capability sources.
 * Explicit model settings take precedence, then the environment table, then
 * the provider's ID-only list.
 */
export function buildNativeModelCatalog(
  capabilities: ProtocolModelCapabilityMap,
  discoveredModelIds: readonly string[] = [],
  overrides: Record<string, NativeModelOverride> = {},
  discoveryError?: string,
): ModelCatalogState {
  const ids = new Set<string>([
    ...discoveredModelIds,
    ...Object.keys(capabilities),
    ...Object.keys(overrides),
  ]);
  const models: ModelCatalogModel[] = [];

  try {
    for (const model of ids) {
      validateModelId(model);
      const capability = Object.hasOwn(capabilities, model)
        ? capabilities[model]
        : undefined;
      const override = Object.hasOwn(overrides, model)
        ? overrides[model]
        : undefined;
      const base = baseReasoning(model, capability);
      const supportedReasoningEfforts =
        override?.supportedReasoningEfforts === undefined
          ? base.efforts
          : override.supportedReasoningEfforts.filter(
              (effort) => effort.trim() !== PROVIDER_DEFAULT_EFFORT,
            );
      const defaultReasoningEffort =
        override?.defaultReasoningEffort !== undefined
          ? override.defaultReasoningEffort.trim() === PROVIDER_DEFAULT_EFFORT
            ? ""
            : override.defaultReasoningEffort
          : override?.supportedReasoningEfforts === undefined
            ? base.defaultEffort
            : "";
      if (
        defaultReasoningEffort &&
        !supportedReasoningEfforts.includes(defaultReasoningEffort)
      ) {
        return catalogError(
          `entry for model ${model} requires a supported defaultReasoningEffort`,
          overrides,
          discoveryError,
        );
      }

      const budget = resolveNativeModelBudget(
        {
          contextWindowTokens:
            override?.contextWindowTokens ?? capability?.contextWindowTokens,
          outputReserveTokens:
            override?.outputReserveTokens ?? capability?.outputReserveTokens,
        },
        model,
      );

      models.push({
        id: model,
        model,
        displayName: model,
        description: "",
        hidden: false,
        isDefault: false,
        defaultReasoningEffort,
        supportedReasoningEfforts: supportedReasoningEfforts.map(
          (reasoningEffort) => ({ reasoningEffort, description: "" }),
        ),
        ...(budget === undefined
          ? {}
          : {
              contextWindowTokens: budget.contextWindowTokens,
              outputReserveTokens: budget.outputReserveTokens,
            }),
      });
    }
  } catch (error) {
    return catalogError(
      error instanceof Error ? error.message : String(error),
      overrides,
      discoveryError,
    );
  }

  return {
    status: models.length > 0 ? "ready" : discoveryError ? "error" : "empty",
    models,
    ...(discoveryError && models.length === 0 ? { error: discoveryError } : {}),
    nativeSettings: {
      overrides: cloneOverrides(overrides),
      ...(discoveryError ? { discoveryError } : {}),
    },
  };
}
