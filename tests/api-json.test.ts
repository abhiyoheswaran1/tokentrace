import { describe, expect, it } from "vitest";
import {
  MAX_JSON_BODY_BYTES,
  readJsonObject,
  readOptionalJsonObject
} from "@/src/lib/api-json";

function jsonRequest(body: string, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body
  });
}

function streamedRequest(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    }
  });

  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: stream,
    duplex: "half"
  } as RequestInit & { duplex: "half" });
}

describe("api-json helpers", () => {
  it("parses valid JSON objects", async () => {
    const result = await readJsonObject(jsonRequest(JSON.stringify({ ok: true, count: 2 })));
    expect(result).toEqual({ ok: true, body: { ok: true, count: 2 } });

    const optional = await readOptionalJsonObject(jsonRequest(JSON.stringify({ force: true })));
    expect(optional).toEqual({ ok: true, body: { force: true } });
  });

  it("handles empty and whitespace-only bodies according to allowEmpty", async () => {
    const requiredEmpty = await readJsonObject(new Request("http://localhost/api/test", { method: "POST" }));
    expect(requiredEmpty).toEqual({ ok: false, error: "request body must be valid JSON" });

    const requiredWhitespace = await readJsonObject(jsonRequest("   \n\t "));
    expect(requiredWhitespace).toEqual({ ok: false, error: "request body must be valid JSON" });

    const optionalEmpty = await readOptionalJsonObject(new Request("http://localhost/api/test", { method: "POST" }));
    expect(optionalEmpty).toEqual({ ok: true, body: {} });

    const optionalWhitespace = await readOptionalJsonObject(jsonRequest("   \n\t "));
    expect(optionalWhitespace).toEqual({ ok: true, body: {} });
  });

  it("rejects malformed JSON", async () => {
    const result = await readJsonObject(jsonRequest("{bad"));
    expect(result).toEqual({ ok: false, error: "request body must be valid JSON" });
  });

  it("rejects non-object JSON values", async () => {
    for (const raw of ["null", "[]", '"hello"', "42", "true"]) {
      const result = await readJsonObject(jsonRequest(raw));
      expect(result, raw).toEqual({ ok: false, error: "request body must be a JSON object" });

      const optional = await readOptionalJsonObject(jsonRequest(raw));
      expect(optional, raw).toEqual({ ok: false, error: "request body must be a JSON object" });
    }
  });

  it("rejects requests whose Content-Length exceeds MAX_JSON_BODY_BYTES", async () => {
    const request = jsonRequest("{}", {
      "content-length": String(MAX_JSON_BODY_BYTES + 1)
    });
    const result = await readJsonObject(request);
    expect(result).toEqual({ ok: false, error: "request body is too large" });
  });

  it("rejects streamed bodies exceeding MAX_JSON_BODY_BYTES without Content-Length", async () => {
    const half = Math.ceil(MAX_JSON_BODY_BYTES / 2);
    const chunkA = new Uint8Array(half).fill(0x20);
    const chunkB = new Uint8Array(MAX_JSON_BODY_BYTES - half + 1).fill(0x20);
    const result = await readJsonObject(streamedRequest([chunkA, chunkB]));
    expect(result).toEqual({ ok: false, error: "request body is too large" });
  });

  it("preserves multi-byte UTF-8 sequences split across chunks", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ label: "café 🚀" }));
    const midpoint = Math.floor(bytes.length / 2);
    const result = await readJsonObject(
      streamedRequest([bytes.slice(0, midpoint), bytes.slice(midpoint)])
    );
    expect(result).toEqual({ ok: true, body: { label: "café 🚀" } });
  });
});
