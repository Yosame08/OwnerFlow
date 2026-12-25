import type { ProtocolFetch } from "./openaiResponses";
import { openAIModelsUrl } from "./openaiEndpoints";

export interface OpenAIResponseModelsOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: ProtocolFetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function listOpenAIResponseModels(
  options: OpenAIResponseModelsOptions,
): Promise<string[]> {
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await fetcher(openAIModelsUrl(options.baseUrl), {
      method: "GET",
      headers: {
        authorization: `Bearer ${options.apiKey}`,
        accept: "application/json",
      },
      redirect: "error",
    });
  } catch {
    throw new Error("Model list request failed");
  }

  if (!response.ok) {
    throw new Error(`Model list request failed with HTTP ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Model list response is invalid JSON");
  }
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error("Model list response must contain a data array");
  }

  const ids = new Set<string>();
  for (const item of payload.data) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      item.id.trim().length === 0
    ) {
      throw new Error("Model list response contains an invalid model id");
    }
    ids.add(item.id);
  }
  return [...ids];
}
