/**
 * @jest-environment node
 */
import { ComprehendRedactor } from "../../../../../dist/redactor/src/lib/aws-comprehend/comprehendRedactor.js";

const MOCK_AWS_REGION = "us-east-1";

// Build a mock AWS Comprehend client whose send() behaves like
// DetectPiiEntities: it scans the received text for an email address and a
// phone number and returns them as PII entities. No real AWS calls are made.
function createMockClient() {
    const calls: string[] = [];
    const client = {
        send: async (command: any) => {
            const text: string = command.input.Text;
            calls.push(text);
            const entities: any[] = [];
            const emailMatch = text.match(/[\w.]+@[\w.]+\.com/);
            if (emailMatch) {
                entities.push({
                    Type: "EMAIL",
                    BeginOffset: emailMatch.index!,
                    EndOffset: emailMatch.index! + emailMatch[0].length,
                    Score: 0.99,
                });
            }
            const phoneMatch = text.match(/\d{3}-\d{3}-\d{4}/);
            if (phoneMatch) {
                entities.push({
                    Type: "PHONE",
                    BeginOffset: phoneMatch.index!,
                    EndOffset: phoneMatch.index! + phoneMatch[0].length,
                    Score: 0.85,
                });
            }
            return { Entities: entities };
        },
    };
    return { client: client as any, calls };
}

describe("ComprehendRedactor", () => {
    it("should redact PII with the default mask", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({
            client,
            text: "Contact jane.doe@example.com or call 555-123-4567 today.",
        });

        expect(result.redactedText).toEqual("Contact [REDACTED] or call [REDACTED] today.");
        expect(result.entities.map((entity) => entity.type)).toEqual(["EMAIL", "PHONE"]);
    });

    it("should redact with type-specific masks when maskByType is true", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({
            client,
            text: "Contact jane.doe@example.com or call 555-123-4567 today.",
            maskByType: true,
        });

        expect(result.redactedText).toEqual("Contact [EMAIL] or call [PHONE] today.");
    });

    it("should use a custom mask when provided", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({
            client,
            text: "Email: jane.doe@example.com",
            mask: "***",
        });

        expect(result.redactedText).toEqual("Email: ***");
    });

    it("should only redact entities at or above minScore", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({
            client,
            text: "Contact jane.doe@example.com or call 555-123-4567 today.",
            minScore: 0.9,
        });

        // EMAIL scores 0.99 and is redacted; PHONE scores 0.85 and is kept.
        expect(result.redactedText).toEqual("Contact [REDACTED] or call 555-123-4567 today.");
        expect(result.entities).toHaveLength(1);
    });

    it("should only redact the requested entity types", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({
            client,
            text: "Contact jane.doe@example.com or call 555-123-4567 today.",
            entityTypes: ["PHONE"],
        });

        expect(result.redactedText).toEqual(
            "Contact jane.doe@example.com or call [REDACTED] today."
        );
    });

    it("should return the text unchanged when no PII is detected", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({
            client,
            text: "Nothing sensitive here.",
        });

        expect(result.redactedText).toEqual("Nothing sensitive here.");
        expect(result.entities).toEqual([]);
    });

    it("should handle empty text without calling Comprehend", async () => {
        const { client, calls } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const result = await redactor.redactPii({ client, text: "" });

        expect(result.redactedText).toEqual("");
        expect(result.entities).toEqual([]);
        expect(calls).toHaveLength(0);
    });

    it("should detect PII entities with offsets into the original text", async () => {
        const { client } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        const entities = await redactor.detectPii({
            client,
            text: "Email: jane.doe@example.com",
        });

        expect(entities).toEqual([{ type: "EMAIL", beginOffset: 7, endOffset: 27, score: 0.99 }]);
    });

    it("should chunk text longer than the Comprehend 5000-byte limit", async () => {
        const { client, calls } = createMockClient();
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        // >5000 bytes of filler with the email in the second chunk.
        const filler = "lorem ipsum dolor sit amet ".repeat(220);
        const text = `${filler}Contact jane.doe@example.com please.`;

        const result = await redactor.redactPii({ client, text });

        expect(calls.length).toBeGreaterThan(1);
        for (const call of calls) {
            expect(Buffer.byteLength(call, "utf8")).toBeLessThanOrEqual(5000);
        }
        expect(result.redactedText).toEqual(`${filler}Contact [REDACTED] please.`);
        expect(result.entities).toHaveLength(1);
        expect(result.entities[0].beginOffset).toEqual(text.indexOf("jane.doe@example.com"));
    });

    it("should propagate errors from the Comprehend client", async () => {
        const failingClient = {
            send: async () => {
                throw new Error("Comprehend unavailable");
            },
        } as any;
        const redactor = new ComprehendRedactor(MOCK_AWS_REGION);

        await expect(redactor.redactPii({ client: failingClient, text: "hello" })).rejects.toThrow(
            "Comprehend unavailable"
        );
    });
});
