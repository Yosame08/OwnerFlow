import type { ProtocolFetch } from "@ownerflow/agent-protocol";

// These fixtures supply models via the environment. Keep discovery requests
// separate from the assertions on actual Responses calls.
export function withEmptyModelList(responses?: ProtocolFetch): ProtocolFetch {
  return async (url, init) => {
    if (init?.method === "GET" && new URL(url).pathname.endsWith("/models")) {
      return Response.json({ data: [] });
    }
    if (responses) return responses(url, init);
    throw new Error("Unexpected provider request in native startup test");
  };
}
