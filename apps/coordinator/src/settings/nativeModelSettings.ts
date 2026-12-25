import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NativeModelOverride } from "@ownerflow/shared";
import { getOwnerFlowDataDir } from "../storage/persistence";
import { validateNativeModelOverride } from "./nativeModelCatalog";

interface PersistedNativeModelSettingsV1 {
  version: 1;
  overrides: Record<string, NativeModelOverride>;
}

function emptyOverrides(): Record<string, NativeModelOverride> {
  return Object.create(null) as Record<string, NativeModelOverride>;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  );
}

export class NativeModelSettingsStore {
  private readonly filePath: string;
  private overrides = emptyOverrides();
  private loadError?: string;
  private loaded = false;
  private mutationChain: Promise<void> = Promise.resolve();

  constructor(dataDir = getOwnerFlowDataDir()) {
    this.filePath = join(dataDir, "native-models.json");
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    let contents: string;
    try {
      contents = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return;
      this.loadError =
        "Native model settings could not be read: " +
        (error instanceof Error ? error.message : String(error));
      return;
    }

    try {
      const parsed = JSON.parse(contents) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        (parsed as { version?: unknown }).version !== 1 ||
        typeof (parsed as { overrides?: unknown }).overrides !== "object" ||
        (parsed as { overrides?: unknown }).overrides === null ||
        Array.isArray((parsed as { overrides?: unknown }).overrides)
      ) {
        throw new Error("Native model settings must use version 1");
      }
      const rawOverrides = (parsed as { overrides: Record<string, unknown> })
        .overrides;
      const validated = emptyOverrides();
      for (const [model, value] of Object.entries(rawOverrides)) {
        validated[model] = validateNativeModelOverride(model, value, true);
      }
      this.overrides = validated;
      this.loadError = undefined;
    } catch (error) {
      this.overrides = emptyOverrides();
      this.loadError =
        "Native model settings are invalid: " +
        (error instanceof Error ? error.message : String(error));
    }
  }

  snapshot(): Record<string, NativeModelOverride> {
    const result = emptyOverrides();
    for (const [model, settings] of Object.entries(this.overrides)) {
      result[model] = validateNativeModelOverride(model, settings, true);
    }
    return result;
  }

  error(): string | undefined {
    return this.loadError;
  }

  async update(
    model: string,
    settings: NativeModelOverride | null,
  ): Promise<Record<string, NativeModelOverride>> {
    const validated =
      settings === null
        ? undefined
        : validateNativeModelOverride(model, settings);
    const mutation = this.mutationChain.then(async () => {
      const next = this.snapshot();
      if (validated === undefined) delete next[model];
      else next[model] = validated;
      await this.write(next);
      this.overrides = next;
      this.loadError = undefined;
    });
    this.mutationChain = mutation.then(
      () => undefined,
      () => undefined,
    );
    await mutation;
    return this.snapshot();
  }

  private async write(
    overrides: Record<string, NativeModelOverride>,
  ): Promise<void> {
    const temporaryPath = join(
      dirname(this.filePath),
      ".native-models-" + randomUUID() + ".json",
    );
    await mkdir(dirname(this.filePath), { recursive: true });
    const catalog: PersistedNativeModelSettingsV1 = {
      version: 1,
      overrides,
    };
    await writeFile(temporaryPath, JSON.stringify(catalog, null, 2), "utf8");
    await rename(temporaryPath, this.filePath);
  }
}
