import { describe, test, expect, vi, beforeEach } from "vitest";
import { AwsComprehend } from "../lib/aws-comprehend/comprehend.js";
import { ComprehendRedactedEndpoint } from "../lib/aws-comprehend/redactedEndpoint.js";

const mockSend = vi.hoisted(() => vi.fn());

vi.mock("@aws-sdk/client-comprehend", () => {
  class FakeComprehendClient {
    send = mockSend;
  }
  class FakeDetectPiiEntitiesCommand {
    input: any;
    constructor(input: any) {
      this.input = input;
    }
  }
  return {
    ComprehendClient: FakeComprehendClient,
    DetectPiiEntitiesCommand: FakeDetectPiiEntitiesCommand,
  };
});

const text = "My name is John Doe and my email is john@example.com";
const nameEntity = {
  Type: "NAME",
  Score: 0.99,
  BeginOffset: text.indexOf("John Doe"),
  EndOffset: text.indexOf("John Doe") + "John Doe".length,
};
const emailEntity = {
  Type: "EMAIL",
  Score: 0.98,
  BeginOffset: text.indexOf("john@example.com"),
  EndOffset: text.indexOf("john@example.com") + "john@example.com".length,
};

function comprehendReturning(entities: any[]) {
  // The mocked Comprehend only "detects" the fixture entities in the
  // fixture text; any other text has no PII, like the real service.
  mockSend.mockImplementation(async (command: any) => ({
    Entities: command.input.Text === text ? entities : [],
  }));
  return new AwsComprehend({ region: "us-east-1" });
}

function detectSubstring(
  chunkText: string,
  needle: string,
  type: string,
  score = 0.99,
) {
  const entities: any[] = [];
  let from = 0;
  for (;;) {
    const idx = chunkText.indexOf(needle, from);
    if (idx === -1) {
      return entities;
    }
    entities.push({
      Type: type,
      Score: score,
      BeginOffset: idx,
      EndOffset: idx + needle.length,
    });
    from = idx + needle.length;
  }
}

function comprehendWithFakeService(detect: (chunkText: string) => any[]) {
  // A fake that behaves like the real service: it rejects any request
  // whose text exceeds Comprehend's 5,000 UTF-8 byte limit, and detects
  // whatever `detect` finds in the chunk it was given (with chunk-local
  // offsets, like the real service).
  mockSend.mockImplementation(async (command: any) => {
    const chunkText: string = command.input.Text;
    if (Buffer.byteLength(chunkText, "utf8") > 5000) {
      throw new Error(
        "TextSizeLimitExceededException: Input text size exceeds limit. " +
          `MaxBytes [5000], ActualBytes [${Buffer.byteLength(chunkText, "utf8")}]`,
      );
    }
    return { Entities: detect(chunkText) };
  });
  return new AwsComprehend({ region: "us-east-1" });
}

function sentChunkTexts(): string[] {
  return mockSend.mock.calls.map((call) => call[0].input.Text);
}

describe("AwsComprehend", () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  describe("detectPiiEntities", () => {
    test("returns the entities reported by Comprehend", async () => {
      const comprehend = comprehendReturning([nameEntity, emailEntity]);
      const entities = await comprehend.detectPiiEntities(text);
      expect(entities).toEqual([nameEntity, emailEntity]);
      expect(mockSend).toHaveBeenCalledTimes(1);
      const command = mockSend.mock.calls[0][0];
      expect(command.input).toEqual({ Text: text, LanguageCode: "en" });
    });

    test("returns an empty array when Comprehend finds nothing", async () => {
      const comprehend = comprehendReturning([]);
      await expect(
        comprehend.detectPiiEntities("hello world"),
      ).resolves.toEqual([]);
    });
  });

  describe("redactPii", () => {
    test("replaces detected spans with [TYPE] labels by default", async () => {
      const comprehend = comprehendReturning([nameEntity, emailEntity]);
      const { redactedText, entities } = await comprehend.redactPii(text);
      expect(redactedText).toBe("My name is [NAME] and my email is [EMAIL]");
      expect(entities).toHaveLength(2);
    });

    test("masks with a repeated character when maskStyle is 'character'", async () => {
      const comprehend = comprehendReturning([emailEntity]);
      const { redactedText } = await comprehend.redactPii(text, {
        maskStyle: "character",
      });
      expect(redactedText).toBe(
        `My name is John Doe and my email is ${"*".repeat("john@example.com".length)}`,
      );
    });

    test("only redacts the entity types listed in entityTypes", async () => {
      const comprehend = comprehendReturning([nameEntity, emailEntity]);
      const { redactedText, entities } = await comprehend.redactPii(text, {
        entityTypes: ["EMAIL" as any],
      });
      expect(redactedText).toBe("My name is John Doe and my email is [EMAIL]");
      expect(entities).toEqual([emailEntity]);
    });

    test("skips entities below minScore", async () => {
      const comprehend = comprehendReturning([nameEntity, emailEntity]);
      const { redactedText } = await comprehend.redactPii(text, {
        minScore: 0.99,
      });
      expect(redactedText).toBe(
        "My name is [NAME] and my email is john@example.com",
      );
    });

    test("leaves the text untouched when nothing is detected", async () => {
      const comprehend = comprehendReturning([]);
      const { redactedText, entities } = await comprehend.redactPii(text);
      expect(redactedText).toBe(text);
      expect(entities).toEqual([]);
    });
  });

  describe("redactMessages", () => {
    test("redacts every message content and preserves roles", async () => {
      const comprehend = comprehendReturning([nameEntity, emailEntity]);
      const messages = [
        { role: "user", content: text },
        { role: "assistant", content: "Sure, I can help with that." },
      ];
      const redacted = await comprehend.redactMessages(messages as any);
      expect(redacted[0]).toEqual({
        role: "user",
        content: "My name is [NAME] and my email is [EMAIL]",
      });
      expect(redacted[1]).toEqual(messages[1]);
      // original messages are not mutated
      expect(messages[0].content).toBe(text);
    });
  });

  describe("long texts (chunking)", () => {
    const email = "jane@example.com";
    // 27 bytes per repetition * 250 = 6,750 bytes: over the limit.
    const filler = "lorem ipsum dolor sit amet ".repeat(250);
    const longText = filler + "contact " + email + " today";

    test("sends a text of exactly 5,000 bytes in a single request", async () => {
      const exact = "a".repeat(5000);
      const comprehend = comprehendWithFakeService(() => []);
      await comprehend.detectPiiEntities(exact);
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(sentChunkTexts()).toEqual([exact]);
    });

    test("splits a text of 5,001 bytes into two requests", async () => {
      const over = "a".repeat(5001);
      const comprehend = comprehendWithFakeService(() => []);
      await comprehend.detectPiiEntities(over);
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(sentChunkTexts().join("")).toBe(over);
    });

    test("chunks long texts and remaps entity offsets to the full text", async () => {
      const comprehend = comprehendWithFakeService((chunk) =>
        detectSubstring(chunk, email, "EMAIL"),
      );
      const entities = await comprehend.detectPiiEntities(longText);

      // The fake service throws on any request over 5,000 bytes, so
      // reaching this point already proves every chunk respected the
      // limit; the chunks must also partition the original text exactly.
      expect(mockSend.mock.calls.length).toBeGreaterThan(1);
      expect(sentChunkTexts().join("")).toBe(longText);
      for (const chunk of sentChunkTexts()) {
        expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(5000);
      }

      const begin = longText.indexOf(email);
      expect(entities).toEqual([
        {
          Type: "EMAIL",
          Score: 0.99,
          BeginOffset: begin,
          EndOffset: begin + email.length,
        },
      ]);
      expect(
        longText.slice(entities[0].BeginOffset, entities[0].EndOffset),
      ).toBe(email);
    });

    test("never splits a multi-byte UTF-8 character across chunks", async () => {
      // Each rocket is 4 UTF-8 bytes (a surrogate pair in UTF-16);
      // 2,000 of them are 8,000 bytes, well over the limit.
      const emojiText = "🚀".repeat(2000) + " " + email;
      const comprehend = comprehendWithFakeService((chunk) =>
        detectSubstring(chunk, email, "EMAIL"),
      );
      const entities = await comprehend.detectPiiEntities(emojiText);

      const chunks = sentChunkTexts();
      expect(chunks.length).toBeGreaterThan(1);
      // No character was lost, duplicated or corrupted by a split.
      expect(chunks.join("")).toBe(emojiText);
      for (const chunk of chunks) {
        expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(5000);
        expect(chunk.isWellFormed()).toBe(true);
      }

      const begin = emojiText.indexOf(email);
      expect(entities).toEqual([
        {
          Type: "EMAIL",
          Score: 0.99,
          BeginOffset: begin,
          EndOffset: begin + email.length,
        },
      ]);
    });

    test("redactPii redacts PII found in a later chunk", async () => {
      const comprehend = comprehendWithFakeService((chunk) =>
        detectSubstring(chunk, email, "EMAIL"),
      );
      const { redactedText, entities } = await comprehend.redactPii(longText);
      expect(redactedText).toBe(filler + "contact [EMAIL] today");
      expect(entities).toHaveLength(1);
    });

    test("redactMessages redacts long message contents", async () => {
      const comprehend = comprehendWithFakeService((chunk) =>
        detectSubstring(chunk, email, "EMAIL"),
      );
      const [redacted] = await comprehend.redactMessages([
        { role: "user", content: longText },
      ] as any);
      expect(redacted.content).toBe(filler + "contact [EMAIL] today");
    });
  });

  describe("overlapping entities", () => {
    test("merges a nested entity into its containing span", async () => {
      // Comprehend can report overlapping spans, e.g. a NAME inside an
      // ADDRESS. Replacing both spans naively corrupts the text.
      const overlapText = "John Doe lives in Springfield";
      mockSend.mockImplementation(async () => ({
        Entities: [
          { Type: "ADDRESS", Score: 0.9, BeginOffset: 0, EndOffset: 29 },
          { Type: "NAME", Score: 0.99, BeginOffset: 0, EndOffset: 8 },
        ],
      }));
      const comprehend = new AwsComprehend({ region: "us-east-1" });
      const { redactedText, entities } =
        await comprehend.redactPii(overlapText);
      expect(redactedText).toBe("[NAME]");
      expect(entities).toEqual([
        { Type: "NAME", Score: 0.99, BeginOffset: 0, EndOffset: 29 },
      ]);
    });

    test("merges partially overlapping spans into their union", async () => {
      const overlapText = "alpha beta gamma delta";
      mockSend.mockImplementation(async () => ({
        Entities: [
          { Type: "NAME", Score: 0.9, BeginOffset: 6, EndOffset: 16 },
          { Type: "ADDRESS", Score: 0.8, BeginOffset: 11, EndOffset: 22 },
        ],
      }));
      const comprehend = new AwsComprehend({ region: "us-east-1" });
      const { redactedText, entities } =
        await comprehend.redactPii(overlapText);
      expect(redactedText).toBe("alpha [NAME]");
      expect(entities).toEqual([
        { Type: "NAME", Score: 0.9, BeginOffset: 6, EndOffset: 22 },
      ]);
    });

    test("keeps adjacent (touching) entities separate", async () => {
      mockSend.mockImplementation(async () => ({
        Entities: [
          { Type: "NAME", Score: 0.99, BeginOffset: 0, EndOffset: 8 },
          { Type: "EMAIL", Score: 0.98, BeginOffset: 8, EndOffset: 24 },
        ],
      }));
      const comprehend = new AwsComprehend({ region: "us-east-1" });
      const { redactedText, entities } = await comprehend.redactPii(
        "John Doejohn@example.com",
      );
      expect(redactedText).toBe("[NAME][EMAIL]");
      expect(entities).toHaveLength(2);
    });
  });
});

describe("ComprehendRedactedEndpoint", () => {
  beforeEach(() => {
    mockSend.mockReset();
  });

  test("redacts the prompt before delegating chat to the wrapped endpoint", async () => {
    const comprehend = comprehendReturning([nameEntity, emailEntity]);
    const innerChat = vi.fn().mockResolvedValue({ content: "ok" });
    const endpoint = new ComprehendRedactedEndpoint(
      { chat: innerChat },
      comprehend,
    );

    const response = await endpoint.chat({ prompt: text, model: "gpt-4" });

    expect(innerChat).toHaveBeenCalledTimes(1);
    expect(innerChat.mock.calls[0][0]).toEqual({
      prompt: "My name is [NAME] and my email is [EMAIL]",
      model: "gpt-4",
    });
    expect(response).toEqual({ content: "ok" });
  });

  test("redacts message contents before delegating chat", async () => {
    const comprehend = comprehendReturning([emailEntity]);
    const innerChat = vi.fn().mockResolvedValue({ content: "ok" });
    const endpoint = new ComprehendRedactedEndpoint(
      { chat: innerChat },
      comprehend,
    );

    await endpoint.chat({ messages: [{ role: "user", content: text }] });

    expect(innerChat.mock.calls[0][0].messages).toEqual([
      { role: "user", content: "My name is John Doe and my email is [EMAIL]" },
    ]);
  });

  test("AwsComprehend.chain returns a working redacted endpoint", async () => {
    const comprehend = comprehendReturning([nameEntity]);
    const innerChat = vi.fn().mockResolvedValue({ content: "ok" });
    const endpoint = comprehend.chain({ chat: innerChat });

    expect(endpoint).toBeInstanceOf(ComprehendRedactedEndpoint);
    await endpoint.chat({ prompt: text });
    expect(innerChat.mock.calls[0][0].prompt).toBe(
      "My name is [NAME] and my email is john@example.com",
    );
  });
});
