import { applyRedactions, ComprehendPIIRedactor, withPiiRedaction } from "../lib/comprehend/comprehendRedactor.js";

const fakeClient = (entities: any[]) => ({
    detectPiiEntities: async (input: { Text: string }) => ({ Entities: entities.map((e) => ({ ...e })) }),
});

describe("applyRedactions", () => {
    test("redacts detected entities and preserves surrounding text", () => {
        const text = "Email jane@example.com or call 555-0100 today.";
        const out = applyRedactions(text, [
            { Type: "EMAIL", Score: 0.99, BeginOffset: 6, EndOffset: 22 },
            { Type: "PHONE", Score: 0.95, BeginOffset: 31, EndOffset: 39 },
        ]);
        expect(out.text).toBe("Email [REDACTED] or call [REDACTED] today.");
        expect(out.redactions.map((r) => r.type)).toEqual(["EMAIL", "PHONE"]);
        expect(out.entities).toHaveLength(2);
    });

    test("respects minScore and entityTypes", () => {
        const text = "John Smith lives in Paris";
        const entities = [
            { Type: "NAME", Score: 0.91, BeginOffset: 0, EndOffset: 10 },
            { Type: "ADDRESS", Score: 0.8, BeginOffset: 20, EndOffset: 25 },
            { Type: "NAME", Score: 0.4, BeginOffset: 11, EndOffset: 16 },
        ];
        const out = applyRedactions(text, entities, { minScore: 0.85, entityTypes: ["NAME"], replacement: "***" });
        expect(out.text).toBe("*** lives in Paris");
        expect(out.redactions).toHaveLength(1);
    });

    test("handles overlapping and out-of-range offsets safely", () => {
        const text = "hello world";
        const out = applyRedactions(text, [
            { Type: "A", Score: 0.9, BeginOffset: 0, EndOffset: 5 },
            { Type: "B", Score: 0.8, BeginOffset: 3, EndOffset: 8 },
            { Type: "C", Score: 0.9, BeginOffset: 6, EndOffset: 999 },
            { Type: "D", Score: 0.9, BeginOffset: 9, EndOffset: 9 },
        ]);
        expect(out.text).toBe("[REDACTED] [REDACTED]");
        expect(out.redactions.map((r) => r.type)).toEqual(["A", "C"]);
    });

    test("empty entity list leaves text unchanged", () => {
        expect(applyRedactions("no pii here", []).text).toBe("no pii here");
    });
});

describe("ComprehendPIIRedactor", () => {
    test("redactChatOptions redacts prompt and message contents without mutating input", async () => {
        let call = 0;
        const redactor = new ComprehendPIIRedactor({
            client: {
                detectPiiEntities: async ({ Text }) => {
                    call += 1;
                    const idx = Text.indexOf("secret@example.com");
                    return {
                        Entities:
                            idx >= 0
                                ? [{ Type: "EMAIL", Score: 0.99, BeginOffset: idx, EndOffset: idx + "secret@example.com".length }]
                                : [],
                    };
                },
            },
        });
        const input = {
            prompt: "mail secret@example.com",
            messages: [{ role: "user", content: "also secret@example.com" }],
            temperature: 0.2,
        };
        const redacted = await redactor.redactChatOptions(input);
        expect(redacted.prompt).toBe("mail [REDACTED]");
        expect(redacted.messages?.[0].content).toBe("also [REDACTED]");
        expect(redacted.temperature).toBe(0.2);
        expect(input.prompt).toBe("mail secret@example.com");
        expect(call).toBe(2);
    });

    test("withPiiRedaction wraps chat and streamedChat and chains", async () => {
        const received: any[] = [];
        const endpoint = {
            async chat(options: any) {
                received.push(options);
                return { content: "ok" };
            },
            async streamedChat(options: any) {
                received.push(options);
                return { content: "streamed" };
            },
        };
        const redactor = new ComprehendPIIRedactor({
            client: {
                detectPiiEntities: async ({ Text }) => {
                    const idx = Text.indexOf("Alice");
                    return {
                        Entities: idx >= 0 ? [{ Type: "NAME", Score: 0.99, BeginOffset: idx, EndOffset: idx + 5 }] : [],
                    };
                },
            },
        });
        const wrapped = withPiiRedaction(endpoint, redactor);
        expect(await wrapped.chat({ prompt: "Hello Alice" })).toEqual({ content: "ok" });
        expect(received[0].prompt).toBe("Hello [REDACTED]");
        expect(await wrapped.streamedChat({ prompt: "Hello Alice" })).toEqual({ content: "streamed" });
        expect(received[1].prompt).toBe("Hello [REDACTED]");
        const double = wrapped.withRedaction(redactor);
        await double.chat({ prompt: "Hello Alice" });
        expect(received[2].prompt).toBe("Hello [REDACTED]");
    });

    test("minScore and entityTypes are forwarded to redact", async () => {
        const redactor = new ComprehendPIIRedactor({
            minScore: 0.9,
            entityTypes: ["PHONE"],
            replacement: "#",
            client: fakeClient([
                { Type: "EMAIL", Score: 0.99, BeginOffset: 0, EndOffset: 5 },
                { Type: "PHONE", Score: 0.95, BeginOffset: 6, EndOffset: 11 },
                { Type: "PHONE", Score: 0.5, BeginOffset: 12, EndOffset: 17 },
            ]),
        });
        const out = await redactor.redact("aaaaa bbbbb ccccc");
        expect(out.text).toBe("aaaaa # ccccc");
    });
});
