export const MAX_MCP_BYTES = 1024 * 1024;
export const MAX_MCP_ELEMENTS = 10_000;
const MAX_DEPTH = 64;

/** Validate before SDK/schema traversal, including chunked requests without a length header. */
export async function validateMcpRequest(request: Request): Promise<Response | null> {
  if (request.method !== "POST") return null;
  const reject = (message: string, status: number) => Response.json({ error: message }, { status });
  if (request.headers.get("content-encoding") && request.headers.get("content-encoding") !== "identity") {
    return reject("Compressed MCP requests are not supported", 415);
  }
  if (Number(request.headers.get("content-length")) > MAX_MCP_BYTES) {
    return reject("MCP request exceeds byte limit", 413);
  }
  const reader = request.clone().body?.getReader();
  if (!reader) return reject("Missing MCP request body", 400);
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_MCP_BYTES) {
        // Cancel both tee branches without waiting for either branch's promise.
        void reader.cancel().catch(() => {});
        void request.body?.cancel().catch(() => {});
        return reject("MCP request exceeds byte limit", 413);
      }
      chunks.push(value);
    }
    const body = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return reject("MCP batch requests are not supported", 400);
    }
    const pending: { value: unknown; depth: number }[] = [{ value: json, depth: 0 }];
    let elements = 0;
    while (pending.length) {
      const { value, depth } = pending.pop()!;
      if (!value || typeof value !== "object") continue;
      if (depth > MAX_DEPTH) return reject("MCP nesting limit exceeded", 413);
      const children = Object.values(value);
      elements += children.length;
      if (elements > MAX_MCP_ELEMENTS) return reject("MCP element limit exceeded", 413);
      for (const child of children) pending.push({ value: child, depth: depth + 1 });
    }
    return null;
  } catch {
    return reject("Invalid MCP JSON", 400);
  }
}
