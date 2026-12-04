import { describe, it, expect } from "vitest";
import {
  ComprehendRedactor,
  type ComprehendClientLike,
} from "../../lib/aws-comprehend/comprehendRedactor.js";

/**
 * A fake Comprehend client that mimics DetectPiiEntities: it "detects"
 * a fixed set of literal strings in whatever text it is sent and reports
 * their offsets, exactly like the real service would. No AWS account or
 * credentials are involved.
 */
const KNOWN_PII: { value: string; type: string; score: number }[] = [
  { value: "john.doe@example.com", type: "EMAIL", score: 0.99 },
  { value: "John Doe", type: "NAME", score: 0.98 },
  { value: "123-45-6789", type: "SSN", score: 0.97 },
  { value: "4111-1111-1111-1111", type: "CREDIT_DEBIT_NUMBER", score: 0.96 },
];

function createFakeClient(): ComprehendClientLike {
  return {
    send: async (command: any) => {
      const text: string = command.input.Text;
      const entities = [];
      for (const pii of KNOWN_PII) {
        let index = text.indexOf(pii.value);
        while (index !== -1) {
          entities.push({
            Type: pii.type,
            Score: pii.score,
            BeginOffset: index,
            EndOffset: index + pii.value.length,
          });
          index = text.indexOf(pii.value, index + 1);
        }
      }
      return { Entities: entities };
    },
  } as ComprehendClientLike;
}

function createRedactor(options = {}) {
  return new ComprehendRedactor({ client: createFakeClient(), ...options });
}

describe("ComprehendRedactor", () => {
  it("redacts detected PII with asterisks of matching length by default", async () => {
    const redactor = createRedactor();
    const result = await redactor.redactText(
      "Reach John Doe at john.doe@example.com please",
    );
    expect(result.redactedText).toBe(
      "Reach ******** at ******************** please",
    );
    expect(result.entities).toHaveLength(2);
    expect(result.entities.map((e) => e.Type)).toEqual(["NAME", "EMAIL"]);
  });

  it("supports a fixed replacement string", async () => {
    const redactor = createRedactor({ replacement: "[REDACTED]" });
    const redacted = await redactor.redact("SSN: 123-45-6789");
    expect(redacted).toBe("SSN: [REDACTED]");
  });

  it("supports a replacement function that sees the entity type", async () => {
    const redactor = createRedactor();
    const redacted = await redactor.redact(
      "Card 4111-1111-1111-1111 belongs to John Doe",
      { replacement: (entity) => `[${entity.Type}]` },
    );
    expect(redacted).toBe("Card [CREDIT_DEBIT_NUMBER] belongs to [NAME]");
  });

  it("filters by entity type and minimum score", async () => {
    const redactor = createRedactor();
    const text = "John Doe, john.doe@example.com, 123-45-6789";
    const emailsOnly = await redactor.redactText(text, {
      entityTypes: ["EMAIL"],
    });
    expect(emailsOnly.redactedText).toBe(
      "John Doe, ********************, 123-45-6789",
    );
    const highConfidence = await redactor.redactText(text, {
      minScore: 0.985,
    });
    // Only EMAIL (0.99) clears a 0.985 threshold.
    expect(highConfidence.entities).toHaveLength(1);
    expect(highConfidence.entities[0].Type).toBe("EMAIL");
  });

  it("containsPii reports whether any accepted entity is present", async () => {
    const redactor = createRedactor();
    expect(await redactor.containsPii("no secrets here")).toBe(false);
    expect(await redactor.containsPii("mail john.doe@example.com")).toBe(true);
    expect(await redactor.redact("")).toBe("");
  });

  it("chunks text longer than the 5000-byte limit and remaps offsets", async () => {
    const redactor = createRedactor();
    const filler = "lorem ipsum dolor sit amet ".repeat(300); // 8100 bytes
    const text = `${filler} contact john.doe@example.com end`;
    expect(new TextEncoder().encode(text).length).toBeGreaterThan(5000);

    const result = await redactor.redactText(text);
    const emailIndex = text.indexOf("john.doe@example.com");
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0].BeginOffset).toBe(emailIndex);
    expect(result.entities[0].EndOffset).toBe(
      emailIndex + "john.doe@example.com".length,
    );
    expect(result.redactedText).toBe(
      `${filler} contact ******************** end`,
    );
  });

  it("does not split multi-byte characters while chunking", async () => {
    const redactor = createRedactor();
    // Each "é" is 2 UTF-8 bytes; 3000 of them exceed the byte limit
    // while staying under it in character count.
    const text = `${"é".repeat(3000)} john.doe@example.com`;
    const result = await redactor.redactText(text);
    expect(result.redactedText).toBe(
      `${"é".repeat(3000)} ********************`,
    );
  });

  it("redactChatOptions redacts prompt and message contents", async () => {
    const redactor = createRedactor();
    const options = {
      prompt: "Summarize the file of John Doe",
      messages: [
        { role: "user", content: "My SSN is 123-45-6789" },
        { role: "assistant", content: "Sure, go ahead" },
      ],
      model: "gpt-4o",
    };
    const redacted = await redactor.redactChatOptions(options);
    expect(redacted.prompt).toBe("Summarize the file of ********");
    expect(redacted.messages[0].content).toBe("My SSN is ***********");
    expect(redacted.messages[1].content).toBe("Sure, go ahead");
    expect(redacted.model).toBe("gpt-4o");
    // The caller's object is not mutated.
    expect(options.prompt).toBe("Summarize the file of John Doe");
  });

  it("withRedaction chains redaction into an existing endpoint client", async () => {
    const redactor = createRedactor();
    const calls: any[] = [];
    const fakeChatClient = {
      async chat(chatOptions: any) {
        calls.push(chatOptions);
        return { content: "ok" };
      },
      async unrelated(value: number) {
        return value * 2;
      },
    };
    const safeClient = redactor.withRedaction(fakeChatClient);
    const response = await safeClient.chat({
      prompt: "Email john.doe@example.com",
      messages: [{ role: "user", content: "I am John Doe" }],
    });
    expect(response).toEqual({ content: "ok" });
    expect(calls[0].prompt).toBe("Email ********************");
    expect(calls[0].messages[0].content).toBe("I am ********");
    // Methods without prompt/messages pass through untouched.
    expect(await safeClient.unrelated(21)).toBe(42);
  });
});
