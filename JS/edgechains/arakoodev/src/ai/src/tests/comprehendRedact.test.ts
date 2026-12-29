import { describe, test, expect } from "vitest";
import { ComprehendRedact } from "../lib/comprehend/comprehend.js";

function mockClient(entities: Array<{ Type: string; BeginOffset: number; EndOffset: number; Score: number }>) {
    return {
        send: async () => ({ Entities: entities }),
    };
}

const SAMPLE = "Hi, my name is John Smith and my email is john@example.com";
//                0123456789012345678901234567890123456789012345678901234567
// John Smith at 15-25, john@example.com at 40-57

const ENTITIES = [
    { Type: "NAME", BeginOffset: 15, EndOffset: 25, Score: 0.99 },
    { Type: "EMAIL", BeginOffset: 42, EndOffset: 58, Score: 0.98 },
];

describe("ComprehendRedact", () => {
    test("detectPII returns typed entity list", async () => {
        const r = new ComprehendRedact({ client: mockClient(ENTITIES) as never });
        const entities = await r.detectPII(SAMPLE);
        expect(entities).toHaveLength(2);
        expect(entities[0].type).toBe("NAME");
        expect(entities[1].type).toBe("EMAIL");
    });

    test("redact masks entities by type back-to-front", async () => {
        const r = new ComprehendRedact({ client: mockClient(ENTITIES) as never });
        const { redacted } = await r.redact(SAMPLE);
        expect(redacted).toBe("Hi, my name is [NAME] and my email is [EMAIL]");
        expect(redacted).not.toContain("John Smith");
        expect(redacted).not.toContain("john@example.com");
    });

    test("redact honors custom replacement", async () => {
        const r = new ComprehendRedact({ client: mockClient(ENTITIES) as never });
        const { redacted } = await r.redact(SAMPLE, { replacement: "***" });
        expect(redacted).toBe("Hi, my name is *** and my email is ***");
    });

    test("redact with no entities returns the text unchanged", async () => {
        const r = new ComprehendRedact({ client: mockClient([]) as never });
        const { redacted, entities } = await r.redact("nothing sensitive here");
        expect(redacted).toBe("nothing sensitive here");
        expect(entities).toHaveLength(0);
    });

    test("redactMessages redacts every message content", async () => {
        const r = new ComprehendRedact({ client: mockClient(ENTITIES) as never });
        const out = await r.redactMessages([
            { role: "user", content: SAMPLE },
            { role: "assistant", content: SAMPLE },
        ]);
        expect(out).toHaveLength(2);
        for (const m of out) {
            expect(m.content).toBe("Hi, my name is [NAME] and my email is [EMAIL]");
            expect(m.role).toBeDefined();
        }
    });

    test("pipe chains redaction into the next endpoint handler", async () => {
        const r = new ComprehendRedact({ client: mockClient(ENTITIES) as never });
        const received: string[] = [];
        const fakeEndpoint = async (redactedPrompt: string) => {
            received.push(redactedPrompt);
            return { content: "llm answer" };
        };
        const chained = r.pipe(fakeEndpoint);
        const result = await chained(SAMPLE) as { content: string };
        expect(received[0]).toBe("Hi, my name is [NAME] and my email is [EMAIL]");
        expect(result.content).toBe("llm answer");
    });

    test("asObservable notifies subscribers with redacted results", async () => {
        const r = new ComprehendRedact({ client: mockClient(ENTITIES) as never });
        const obs = r.asObservable();
        const seen: string[] = [];
        obs.subscribe((v) => { seen.push(v.redacted); });
        await obs.push(SAMPLE);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toBe("Hi, my name is [NAME] and my email is [EMAIL]");
    });

    test("overlapping-order entities keep offsets correct", async () => {
        // entities arriving out of order must still redact correctly
        const disordered = [...ENTITIES].reverse();
        const r = new ComprehendRedact({ client: mockClient(disordered) as never });
        const { redacted } = await r.redact(SAMPLE);
        expect(redacted).toBe("Hi, my name is [NAME] and my email is [EMAIL]");
    });
});
