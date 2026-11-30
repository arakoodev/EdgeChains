import { describe, it, expect, vi, beforeEach } from "vitest";
import axios from "axios";
import { ComprehendRedactor } from "../lib/comprehend/comprehend.js";

vi.mock("axios");

const creds = { accessKeyId: "AKIA_TEST", secretAccessKey: "secret_test", region: "us-east-1" };

describe("ComprehendRedactor", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it("requires AWS credentials", () => {
        expect(() => new ComprehendRedactor({ accessKeyId: "", secretAccessKey: "" })).toThrow(
            /AWS credentials are required/
        );
    });

    it("redacts detected PII entities with stable placeholders", async () => {
        const text = "Email me at john@example.com or call 555-123-4567";
        (axios.post as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
            data: {
                PiiEntities: [
                    { Type: "EMAIL", BeginOffset: 12, EndOffset: 28, Score: 0.99 },
                    { Type: "PHONE", BeginOffset: 37, EndOffset: 49, Score: 0.98 },
                ],
            },
        });
        const r = new ComprehendRedactor(creds);
        const { redactedText, entities } = await r.redact(text);
        expect(redactedText).toBe("Email me at [EMAIL_1] or call [PHONE_1]");
        expect(entities["[EMAIL_1]"]).toBe("john@example.com");
        expect(entities["[PHONE_1]"]).toBe("555-123-4567");
    });

    it("restores placeholders back to original values", async () => {
        const entities = { "[EMAIL_1]": "john@example.com" };
        const r = new ComprehendRedactor(creds);
        expect(r.restore("Contact [EMAIL_1] now", entities)).toBe("Contact john@example.com now");
    });

    it("returns text unchanged when no PII is detected", async () => {
        (axios.post as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
            data: { PiiEntities: [] },
        });
        const r = new ComprehendRedactor(creds);
        const { redactedText, entities } = await r.redact("hello world");
        expect(redactedText).toBe("hello world");
        expect(Object.keys(entities)).toHaveLength(0);
    });

    it("chains with an observable source via redactStream", async () => {
        (axios.post as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
            data: { PiiEntities: [{ Type: "NAME", BeginOffset: 0, EndOffset: 4, Score: 0.9 }] },
        });
        const r = new ComprehendRedactor(creds);
        const received: string[] = [];
        let emit: (v: string) => void = () => undefined;
        const source = {
            subscribe: (fn: (v: string) => void) => {
                emit = fn;
                return { unsubscribe: () => undefined };
            },
        };
        const wrapped = r.redactStream(source);
        // Subscribe first so the wrapped subscriber is registered, then emit.
        wrapped.subscribe((v) => received.push(v));
        emit("John is here");
        await new Promise((res) => setTimeout(res, 10));
        expect(received[0]).toBe("[NAME_1] is here");
    });
});