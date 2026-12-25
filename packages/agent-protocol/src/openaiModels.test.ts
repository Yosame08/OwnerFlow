import { describe, expect, test, vi } from "vitest";

import { listOpenAIResponseModels, type ProtocolFetch } from "./index";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("OpenAI Responses model listing", () => {
  test("uses the default model endpoint and safe GET headers", async () => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(jsonResponse({ data: [] }));

    await expect(
      listOpenAIResponseModels({ apiKey: "test-key", fetch: fetchMock }),
    ).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({
        method: "GET",
        headers: {
          authorization: "Bearer test-key",
          accept: "application/json",
        },
        redirect: "error",
      }),
    );
  });

  test.each([
    ["trailing slash", "https://provider.test/v1/"],
    ["Responses endpoint", "https://provider.test/v1/responses"],
  ])("normalizes a custom %s base URL", async (_label, baseUrl) => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(jsonResponse({ data: [{ id: "model-1" }] }));

    await expect(
      listOpenAIResponseModels({
        apiKey: "test-key",
        baseUrl,
        fetch: fetchMock,
      }),
    ).resolves.toEqual(["model-1"]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://provider.test/v1/models",
    );
  });

  test("preserves provider order and exact IDs while removing duplicates", async () => {
    const fetchMock = vi.fn<ProtocolFetch>().mockResolvedValue(
      jsonResponse({
        data: [
          { id: "model-z" },
          { id: "model-a" },
          { id: "model-z" },
          { id: " model " },
        ],
      }),
    );

    await expect(
      listOpenAIResponseModels({ apiKey: "k", fetch: fetchMock }),
    ).resolves.toEqual(["model-z", "model-a", " model "]);
  });

  test.each([
    ["missing data", {}],
    ["non-array data", { data: {} }],
    ["non-object model", { data: [null] }],
    ["missing model ID", { data: [{}] }],
    ["empty model ID", { data: [{ id: "" }] }],
    ["blank model ID", { data: [{ id: "   " }] }],
  ])("rejects a malformed response with %s", async (_label, payload) => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(jsonResponse(payload));

    await expect(
      listOpenAIResponseModels({ apiKey: "k", fetch: fetchMock }),
    ).rejects.toThrow();
  });

  test("returns HTTP status errors without reading or exposing response data", async () => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(
        jsonResponse({ message: "private response body" }, 401),
      );

    await expect(
      listOpenAIResponseModels({
        apiKey: "private-api-key",
        baseUrl: "https://private-address.test/v1",
        fetch: fetchMock,
      }),
    ).rejects.toThrow("Model list request failed with HTTP 401");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("sanitizes transport and JSON parsing errors without retrying", async () => {
    const fetchMock = vi
      .fn<ProtocolFetch>()
      .mockRejectedValue(
        new Error("private-api-key https://private-address.test body-secret"),
      );
    const transportError = await listOpenAIResponseModels({
      apiKey: "private-api-key",
      baseUrl: "https://private-address.test/v1",
      fetch: fetchMock,
    }).catch((error: unknown) => error);

    expect(transportError).toBeInstanceOf(Error);
    expect((transportError as Error).message).toBe("Model list request failed");
    expect((transportError as Error).message).not.toMatch(
      /private-api-key|private-address|body-secret/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const invalidJsonFetch = vi
      .fn<ProtocolFetch>()
      .mockResolvedValue(new Response("body-secret", { status: 200 }));
    await expect(
      listOpenAIResponseModels({
        apiKey: "private-api-key",
        fetch: invalidJsonFetch,
      }),
    ).rejects.toThrow("Model list response is invalid JSON");
    expect(invalidJsonFetch).toHaveBeenCalledTimes(1);
  });
});
