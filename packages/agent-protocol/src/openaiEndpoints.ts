const DEFAULT_BASE_URL = "https://api.openai.com/v1";

export function openAIResponsesUrl(baseUrl: string | undefined): string {
  const base = (baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  return base.endsWith("/responses") ? base : `${base}/responses`;
}

export function openAIModelsUrl(baseUrl: string | undefined): string {
  return openAIResponsesUrl(baseUrl).replace(/\/responses$/, "/models");
}
