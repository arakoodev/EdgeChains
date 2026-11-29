import type { ComprehendClient } from "@aws-sdk/client-comprehend";
import { ComprehendRedactor, splitIntoChunks } from "../../lib/comprehend/comprehendRedactor";
import { applyRedactions } from "../../lib/comprehend/redact";

/**
 * A fake Comprehend client that mimics DetectPiiEntities: it finds the
 * needles it was configured with in the request text and reports them as
 * PII entities with the given types/scores. No AWS account or network needed.
 */
function fakeClient(needles: { value: string; Type: string; Score?: number }[]) {
    return {
        send: async (command: { input: { Text: string } }) => {
            const text = command.input.Text;
            const Entities = needles
                .map((n) => {
                    const begin = text.indexOf(n.value);
                    if (begin === -1) return undefined;
                    return {
                        Type: n.Type,
                        Score: n.Score ?? 0.99,
                        BeginOffset: begin,
                        EndOffset: begin + n.value.length,
                    };
                })
                .filter((e) => e !== undefined);
            return { Entities };
        },
        destroy: () => undefined,
    } as unknown as ComprehendClient;
}

describe("ComprehendRedactor", () => {
    it("redacts emails and phone numbers with a mask that preserves length", async () => {
        const redactor = new ComprehendRedactor({
            client: fakeClient([
                { value: "jane@example.com", Type: "EMAIL" },
                { value: "555-010-1234", Type: "PHONE" },
            ]),
        });
        const text = "Email jane@example.com or call 555-010-1234 today";
        const { redactedText, entities } = await redactor.redactText(text);
        expect(redactedText).toBe("Email **************** or call ************ today");
        expect(redactedText.length).toBe(text.length);
        expect(entities.map((e) => e.Type)).toEqual(["EMAIL", "PHONE"]);
    });

    it("supports label-style redaction", async () => {
        const redactor = new ComprehendRedactor({
            client: fakeClient([{ value: "jane@example.com", Type: "EMAIL" }]),
            style: "label",
        });
        const { redactedText } = await redactor.redactText("Reach jane@example.com anytime");
        expect(redactedText).toBe("Reach [EMAIL] anytime");
    });

    it("only redacts the configured entity types", async () => {
        const redactor = new ComprehendRedactor({
            client: fakeClient([
                { value: "jane@example.com", Type: "EMAIL" },
                { value: "Jane Doe", Type: "NAME" },
            ]),
            typesToRedact: ["EMAIL"],
        });
        const { redactedText } = await redactor.redactText("Jane Doe uses jane@example.com");
        expect(redactedText).toBe("Jane Doe uses ****************");
    });

    it("skips entities below the minimum confidence", async () => {
        const redactor = new ComprehendRedactor({
            client: fakeClient([
                { value: "maybe-a-name", Type: "NAME", Score: 0.4 },
                { value: "jane@example.com", Type: "EMAIL", Score: 0.98 },
            ]),
            minimumConfidence: 0.8,
        });
        const { redactedText } = await redactor.redactText("maybe-a-name / jane@example.com");
        expect(redactedText).toBe("maybe-a-name / ****************");
    });

    it("returns empty input untouched without calling Comprehend", async () => {
        const redactor = new ComprehendRedactor({
            client: {
                send: async () => {
                    throw new Error("should not be called");
                },
                destroy: () => undefined,
            } as unknown as ComprehendClient,
        });
        await expect(redactor.redactText("")).resolves.toEqual({ redactedText: "", entities: [] });
    });

    it("chunks long documents and rebases entity offsets", async () => {
        const filler = "lorem ipsum dolor sit amet ".repeat(400); // ~10.8k chars > 5000 bytes
        const secret = "secret@example.com";
        const text = filler + secret;
        const redactor = new ComprehendRedactor({
            client: fakeClient([{ value: secret, Type: "EMAIL" }]),
        });
        const { redactedText, entities } = await redactor.redactText(text);
        expect(entities).toHaveLength(1);
        expect(entities[0].BeginOffset).toBe(filler.length);
        expect(redactedText).toBe(filler + "*".repeat(secret.length));
    });
});

describe("splitIntoChunks", () => {
    it("keeps every chunk within the byte budget", () => {
        const text = "word ".repeat(3000);
        const chunks = splitIntoChunks(text, 1000);
        expect(chunks.length).toBeGreaterThan(1);
        for (const chunk of chunks) {
            expect(new TextEncoder().encode(chunk.text).length).toBeLessThanOrEqual(1000);
        }
        expect(chunks.map((c) => c.text).join("")).toBe(text);
        expect(chunks[1].startOffset).toBe(chunks[0].text.length);
    });
});

describe("applyRedactions", () => {
    it("merges overlapping entity spans instead of corrupting the text", () => {
        const text = "call 555-010-1234 now";
        const { redactedText } = applyRedactions(text, [
            { Type: "PHONE", Score: 0.9, BeginOffset: 5, EndOffset: 17 },
            { Type: "PHONE", Score: 0.8, BeginOffset: 9, EndOffset: 17 },
        ]);
        expect(redactedText).toBe("call ************ now");
    });

    it("ignores out-of-range spans", () => {
        const text = "short";
        const { redactedText, entities } = applyRedactions(text, [
            { Type: "NAME", Score: 1, BeginOffset: 0, EndOffset: 999 },
        ]);
        expect(redactedText).toBe("short");
        expect(entities).toHaveLength(0);
    });
});
