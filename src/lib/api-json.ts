export type JsonObject = Record<string, unknown>;

export type JsonObjectResult =
  | { ok: true; body: JsonObject }
  | { ok: false; error: string };

export const MAX_JSON_BODY_BYTES = 1024 * 1024;

async function readJsonObjectText(
  request: Request,
  allowEmpty: boolean,
  maxBytes = MAX_JSON_BODY_BYTES
): Promise<JsonObjectResult> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader.trim());
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, error: "request body is too large" };
    }
  }

  let text: string;

  try {
    if (request.body) {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: "request body is too large" };
        }
        chunks.push(value);
      }

      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      text = new TextDecoder().decode(combined);
    } else {
      text = await request.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) {
        return { ok: false, error: "request body is too large" };
      }
    }
  } catch {
    return { ok: false, error: "request body must be valid JSON" };
  }

  if (!text.trim()) {
    return allowEmpty
      ? { ok: true, body: {} }
      : { ok: false, error: "request body must be valid JSON" };
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, error: "request body must be valid JSON" };
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "request body must be a JSON object" };
  }

  return { ok: true, body: body as JsonObject };
}

export function readJsonObject(request: Request): Promise<JsonObjectResult> {
  return readJsonObjectText(request, false);
}

export function readOptionalJsonObject(request: Request): Promise<JsonObjectResult> {
  return readJsonObjectText(request, true);
}

export function jsonBooleanFlag(value: unknown) {
  return value === true;
}
