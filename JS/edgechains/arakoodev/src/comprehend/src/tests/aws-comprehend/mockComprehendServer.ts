import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny local stand-in for the Amazon Comprehend JSON API (only DetectPiiEntities).
 * It finds emails, phone numbers and a few names with regexes and answers in the same
 * format as AWS (offsets in code points), so the real AWS SDK client can be tested offline.
 */
export const KNOWN_NAMES = ["John Doe", "Jane Smith", "Zoë Müller"];

export function detectWithRegexes(text: string) {
  // map UTF-16 indexes (JS) to code point offsets (Comprehend)
  const codePointIndex: number[] = [];
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    codePointIndex[i] = count;
    const code = text.charCodeAt(i);
    if (!(code >= 0xd800 && code <= 0xdbff)) count++;
  }
  codePointIndex[text.length] = count;
  const toCodePointOffset = (utf16Index: number) => codePointIndex[utf16Index];
  const entities: Array<{
    Type: string;
    Score: number;
    BeginOffset: number;
    EndOffset: number;
  }> = [];
  const patterns: Array<[string, RegExp]> = [
    ["EMAIL", /[\w.+-]+@[\w-]+\.[\w.]+/g],
    ["PHONE", /\+?\d[\d\s-]{7,}\d/g],
    ["NAME", new RegExp(KNOWN_NAMES.join("|"), "g")],
  ];
  for (const [type, regex] of patterns) {
    for (const match of text.matchAll(regex)) {
      const begin = toCodePointOffset(match.index!);
      entities.push({
        Type: type,
        Score: 0.99,
        BeginOffset: begin,
        EndOffset: begin + Array.from(match[0]).length,
      });
    }
  }
  return entities.sort((a, b) => a.BeginOffset - b.BeginOffset);
}

export async function startMockComprehend() {
  const requests: Array<{ target: string; body: any; authorization?: string }> =
    [];

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const target = String(req.headers["x-amz-target"] || "");
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ target, body, authorization: req.headers.authorization });

      if (target !== "Comprehend_20171127.DetectPiiEntities") {
        res.writeHead(400, { "content-type": "application/x-amz-json-1.1" });
        res.end(JSON.stringify({ __type: "UnknownOperationException" }));
        return;
      }
      if (Buffer.byteLength(body.Text, "utf8") > 100_000) {
        res.writeHead(400, { "content-type": "application/x-amz-json-1.1" });
        res.end(
          JSON.stringify({
            __type: "TextSizeLimitExceededException",
            message: "too long",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
      res.end(JSON.stringify({ Entities: detectWithRegexes(body.Text) }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
