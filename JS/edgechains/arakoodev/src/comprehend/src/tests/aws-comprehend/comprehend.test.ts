import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DetectPiiEntitiesCommand } from "@aws-sdk/client-comprehend";
import {
  ComprehendRedactor,
  splitIntoChunks,
  withPiiRedaction,
} from "../../index.js";
import {
  detectWithRegexes,
  startMockComprehend,
} from "./mockComprehendServer.js";

/** A fake client that answers DetectPiiEntities with the regex detector. */
function fakeClient() {
  const send = vi.fn(async (command: DetectPiiEntitiesCommand) => ({
    Entities: detectWithRegexes(command.input.Text!),
  }));
  return { send } as any;
}

describe("ComprehendRedactor (mocked client)", () => {
  it("redacts entities with their type", async () => {
    const client = fakeClient();
    const redactor = new ComprehendRedactor({ client });
    const { redactedText, entities } = await redactor.redact(
      "Hi, I am John Doe, reach me at john.doe@example.com or +1 555 123 4567.",
    );
    expect(redactedText).toBe(
      "Hi, I am [NAME], reach me at [EMAIL] or [PHONE].",
    );
    expect(entities.map((e) => [e.type, e.text])).toEqual([
      ["NAME", "John Doe"],
      ["EMAIL", "john.doe@example.com"],
      ["PHONE", "+1 555 123 4567"],
    ]);
    const command = client.send.mock.calls[0][0];
    expect(command).toBeInstanceOf(DetectPiiEntitiesCommand);
    expect(command.input.LanguageCode).toBe("en");
  });

  it("supports mask mode with a custom character", async () => {
    const redactor = new ComprehendRedactor({
      client: fakeClient(),
      mode: "mask",
      maskCharacter: "#",
    });
    expect(await redactor.redactText("mail: a@b.co")).toBe("mail: ######");
    expect(
      () =>
        new ComprehendRedactor({ client: fakeClient(), maskCharacter: "ab" }),
    ).toThrow();
  });

  it("filters by entity type and min score", async () => {
    const client = {
      send: vi.fn(async () => ({
        Entities: [
          { Type: "NAME", Score: 0.3, BeginOffset: 0, EndOffset: 4 },
          { Type: "EMAIL", Score: 0.9, BeginOffset: 5, EndOffset: 11 },
          { Type: "PHONE", Score: 0.9, BeginOffset: 12, EndOffset: 15 },
        ],
      })),
    } as any;
    const text = "Anna a@b.co 123";
    expect(await new ComprehendRedactor({ client }).redactText(text)).toBe(
      "Anna [EMAIL] [PHONE]",
    );
    expect(
      await new ComprehendRedactor({ client, minScore: 0.1 }).redactText(text),
    ).toBe("[NAME] [EMAIL] [PHONE]");
    expect(
      await new ComprehendRedactor({
        client,
        entityTypes: ["PHONE"],
      }).redactText(text),
    ).toBe("Anna a@b.co [PHONE]");
  });

  it("uses code point offsets (emoji and accents)", async () => {
    const redactor = new ComprehendRedactor({ client: fakeClient() });
    expect(
      await redactor.redactText("🎉🎉 Zoë Müller wrote 😀 zoe@muller.de"),
    ).toBe("🎉🎉 [NAME] wrote 😀 [EMAIL]");
  });

  it("merges overlapping entities", () => {
    const redactor = new ComprehendRedactor({ client: fakeClient() });
    const text = "0123456789";
    expect(
      redactor.applyRedactions(text, [
        { type: "A", score: 1, beginOffset: 2, endOffset: 6, text: "" },
        { type: "B", score: 1, beginOffset: 4, endOffset: 8, text: "" },
      ]),
    ).toBe("01[A][B]89");
  });

  it("splits long texts into several requests and remaps offsets", async () => {
    const client = fakeClient();
    const redactor = new ComprehendRedactor({ client, maxBytesPerRequest: 64 });
    const text = Array.from(
      { length: 10 },
      (_, i) => `user${i}@example.com is John Doe.`,
    ).join(" ");
    const result = await redactor.redact(text);
    expect(client.send.mock.calls.length).toBeGreaterThan(1);
    for (const [command] of client.send.mock.calls) {
      expect(Buffer.byteLength(command.input.Text, "utf8")).toBeLessThanOrEqual(
        64,
      );
    }
    expect(result.redactedText).toBe(
      Array(10).fill("[EMAIL] is [NAME].").join(" "),
    );
  });

  it("returns nothing for empty text without calling AWS", async () => {
    const client = fakeClient();
    const redactor = new ComprehendRedactor({ client });
    expect(await redactor.redact("")).toEqual({
      redactedText: "",
      entities: [],
    });
    expect(await redactor.containsPii("")).toBe(false);
    expect(client.send).not.toHaveBeenCalled();
  });
});

describe("splitIntoChunks", () => {
  it("never exceeds the byte limit and cuts at whitespace", () => {
    const text = Array.from("aaa bbb ccc ddd é€😀 eee");
    const chunks = splitIntoChunks(text, 8);
    expect(chunks.map((c) => text.slice(c.start, c.end).join(""))).toEqual([
      "aaa bbb ",
      "ccc ddd ",
      // é (2 bytes) + € (3) + 😀 (4) don't fit in 8 bytes and there is no whitespace to cut at
      "é€",
      "😀 eee",
    ]);
    for (const c of chunks) {
      expect(
        Buffer.byteLength(text.slice(c.start, c.end).join("")),
      ).toBeLessThanOrEqual(8);
    }
  });
});

describe("withPiiRedaction", () => {
  class FakeEndpoint {
    calls: any[] = [];
    name = "fake";
    async chat(options: { prompt?: string; messages?: any[]; model?: string }) {
      this.calls.push(options);
      return {
        content: `got: ${options.prompt ?? options.messages?.[1]?.content}`,
      };
    }
    async generateEmbeddings({ input }: { input: string[] }) {
      return input.length;
    }
  }

  it("redacts the prompt before it reaches the endpoint", async () => {
    const endpoint = new FakeEndpoint();
    const onRedact = vi.fn();
    const safe = withPiiRedaction(
      endpoint,
      new ComprehendRedactor({ client: fakeClient() }),
      { onRedact },
    );

    const answer = await safe.chat({
      prompt: "Email John Doe at john@doe.com",
      model: "x",
    });

    expect(answer).toEqual({ content: "got: Email [NAME] at [EMAIL]" });
    expect(endpoint.calls[0]).toEqual({
      prompt: "Email [NAME] at [EMAIL]",
      model: "x",
    });
    expect(onRedact).toHaveBeenCalledWith(
      expect.objectContaining({ method: "chat", original: expect.anything() }),
    );
    expect(safe.name).toBe("fake");
  });

  it("redacts every message and keeps other fields", async () => {
    const endpoint = new FakeEndpoint();
    const safe = withPiiRedaction(
      endpoint,
      new ComprehendRedactor({ client: fakeClient() }),
    );
    await safe.chat({
      messages: [
        { role: "system", content: "You are helpful" },
        {
          role: "user",
          content: "Call Jane Smith at +44 20 7946 0958",
          name: "u1",
        },
      ],
    });
    expect(endpoint.calls[0].messages).toEqual([
      { role: "system", content: "You are helpful" },
      { role: "user", content: "Call [NAME] at [PHONE]", name: "u1" },
    ]);
  });

  it("leaves other methods and the original endpoint untouched", async () => {
    const endpoint = new FakeEndpoint();
    const client = fakeClient();
    const safe = withPiiRedaction(
      endpoint,
      new ComprehendRedactor({ client }),
      {
        methods: ["chat"],
      },
    );
    expect(await safe.generateEmbeddings({ input: ["john@doe.com"] })).toBe(1);
    await endpoint.chat({ prompt: "john@doe.com" });
    expect(endpoint.calls[0].prompt).toBe("john@doe.com");
    expect(client.send).not.toHaveBeenCalled();
  });

  it("can chain several redaction steps", async () => {
    const endpoint = new FakeEndpoint();
    const emails = new ComprehendRedactor({
      client: fakeClient(),
      entityTypes: ["EMAIL"],
    });
    const names = new ComprehendRedactor({
      client: fakeClient(),
      entityTypes: ["NAME"],
      mode: "mask",
    });
    const safe = withPiiRedaction(withPiiRedaction(endpoint, emails), names);
    await safe.chat({ prompt: "John Doe <john@doe.com>" });
    expect(endpoint.calls[0].prompt).toBe("******** <[EMAIL]>");
  });
});

describe("ComprehendRedactor with the real AWS SDK client (local mock endpoint)", () => {
  let mock: Awaited<ReturnType<typeof startMockComprehend>>;

  beforeAll(async () => {
    mock = await startMockComprehend();
  });

  afterAll(async () => {
    await mock.close();
  });

  it("signs and sends DetectPiiEntities requests and parses the response", async () => {
    const redactor = new ComprehendRedactor({
      region: "us-east-1",
      endpoint: mock.endpoint,
      credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
    });
    const { redactedText, entities } = await redactor.redact(
      "Patient Jane Smith (jane@clinic.org, +1 202 555 0143) reported pain.",
    );
    expect(redactedText).toBe(
      "Patient [NAME] ([EMAIL], [PHONE]) reported pain.",
    );
    expect(entities).toHaveLength(3);

    const request = mock.requests.at(-1)!;
    expect(request.target).toBe("Comprehend_20171127.DetectPiiEntities");
    expect(request.body).toEqual({
      Text: "Patient Jane Smith (jane@clinic.org, +1 202 555 0143) reported pain.",
      LanguageCode: "en",
    });
    expect(request.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//,
    );
  });

  it("stays under the 100 KB request limit for large texts", async () => {
    const redactor = new ComprehendRedactor({
      region: "us-east-1",
      endpoint: mock.endpoint,
      credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
    });
    const before = mock.requests.length;
    const line = "Contact John Doe at john@doe.com about the order. ";
    const text = line.repeat(5000); // ~250 KB
    const redacted = await redactor.redactText(text);
    expect(mock.requests.length - before).toBe(3);
    expect(redacted).toBe(
      "Contact [NAME] at [EMAIL] about the order. ".repeat(5000),
    );
  });
});
