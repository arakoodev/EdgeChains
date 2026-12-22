import {
    ComprehendClient,
    DetectPiiEntitiesCommand,
    type PiiEntity,
} from "@aws-sdk/client-comprehend";
import axios from "axios";
import { firstValueFrom, Observable, of, Subject, toArray } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { ComprehendRedactor, RedactingEndpoint, type ChatInput } from "../lib/comprehend/index.js";
import { GeminiAI } from "../lib/gemini/gemini.js";
import { OpenAI } from "../lib/openai/openai.js";

vi.mock("axios", () => ({ default: { post: vi.fn(), request: vi.fn() } }));

const span = (BeginOffset: number, EndOffset: number) => ({ BeginOffset, EndOffset });
function detector(Entities: PiiEntity[] = []) {
    return new ComprehendRedactor({ send: async () => ({ Entities }) });
}

describe("ComprehendRedactor", () => {
    it("creates a new command per subscription with the selected language", async () => {
        const send = vi.fn(async (_command: DetectPiiEntitiesCommand) => ({ Entities: [] }));
        const result = new ComprehendRedactor({ send }, "es").redact("Hola");
        expect(send).not.toHaveBeenCalled();
        expect(await firstValueFrom(result)).toBe("Hola");
        await firstValueFrom(result);
        expect(send).toHaveBeenCalledTimes(2);
        const command = send.mock.calls[0][0];
        expect(command).toBeInstanceOf(DetectPiiEntitiesCommand);
        expect(command.input).toEqual({ Text: "Hola", LanguageCode: "es" });
        expect(command).not.toBe(send.mock.calls[1][0]);
    });

    it("round-trips through the AWS SDK using only an in-memory transport", async () => {
        const handle = vi.fn(async (_request: { body?: unknown }) => ({
            response: {
                statusCode: 200,
                headers: { "content-type": "application/x-amz-json-1.1" },
                body: new TextEncoder().encode(JSON.stringify({ Entities: [span(3, 6)] })),
            },
        }));
        const client = new ComprehendClient({
            region: "us-east-1",
            credentials: { accessKeyId: "offline", secretAccessKey: "offline" },
            requestHandler: { handle },
        });
        try {
            const result = await firstValueFrom(new ComprehendRedactor(client).redact("id abc"));
            expect(result).toBe("id [REDACTED]");
            const body = handle.mock.calls[0][0].body;
            const json =
                typeof body === "string" ? body : new TextDecoder().decode(body as Uint8Array);
            expect(JSON.parse(json)).toMatchObject({
                Text: "id abc",
                LanguageCode: "en",
            });
        } finally {
            client.destroy();
        }
    });

    it("uses character offsets after an emoji and masks a span at the end", async () => {
        const result = detector([span(2, 5), span(8, 11)]).redact("🙂 Ana & Bob");
        expect(await firstValueFrom(result)).toBe("🙂 [REDACTED] & [REDACTED]");
    });

    it("merges overlapping, nested and duplicate matches in any order", async () => {
        const result = detector([span(3, 6), span(1, 4), span(1, 4), span(2, 3)]).redact("abcdefg");
        expect(await firstValueFrom(result)).toBe("a[REDACTED]g");
    });

    it("skips empty text and enforces the UTF-8 byte boundary before sending", async () => {
        const send = vi.fn(async () => ({ Entities: [] }));
        const redactor = new ComprehendRedactor({ send });
        expect(await firstValueFrom(redactor.redact(""))).toBe("");
        const limit = "🙂".repeat(25_000);
        await expect(firstValueFrom(redactor.redact(limit + "a"))).rejects.toThrow(RangeError);
        expect(send).not.toHaveBeenCalled();
        expect(await firstValueFrom(redactor.redact(limit))).toBe(limit);
    });

    it.each([
        [undefined],
        [{}],
        [[{}]],
        [[span(-1, 2)]],
        [[span(1, 1)]],
        [[span(2, 1)]],
        [[span(1.5, 2)]],
        [[span(1, 4)]],
        [[span(0, 1), span(2, 5)]],
    ])("blocks malformed detection response %#", async (Entities) => {
        const redactor = new ComprehendRedactor({
            send: async () => ({ Entities: Entities as PiiEntity[] }),
        });
        const call = vi.fn(async () => "unsafe");
        const result = new RedactingEndpoint(redactor, call).call({ prompt: "abc" });
        await expect(firstValueFrom(result)).rejects.toThrow("Comprehend PII detection failed");
        expect(call).not.toHaveBeenCalled();
    });

    it("does not propagate a provider error containing the input", async () => {
        const redactor = new ComprehendRedactor({
            send() {
                throw new Error("secret");
            },
        });
        await expect(firstValueFrom(redactor.redact("secret"))).rejects.toThrow(
            /^Comprehend PII detection failed$/
        );
    });

    it("refuses unsupported content before processing the first field", async () => {
        const send = vi.fn(async () => ({ Entities: [] }));
        const redactor = new ComprehendRedactor({ send });
        for (const input of [
            {},
            { messages: [] },
            { messages: "bad" },
            { prompt: "valid", messages: [{ content: ["image"] }] },
        ]) {
            await expect(firstValueFrom(redactor.redactChat(input as ChatInput))).rejects.toThrow(
                TypeError
            );
        }
        expect(send).not.toHaveBeenCalled();
    });
});

describe("RedactingEndpoint", () => {
    it("routes only masked messages through the actual OpenAI.chat adapter", async () => {
        vi.mocked(axios.post).mockResolvedValueOnce({
            data: { choices: [{ message: { content: "ok" } }] },
        });
        const ai = new OpenAI({ apiKey: "offline", orgId: "offline" });
        const endpoint = new RedactingEndpoint(detector([span(0, 3)]), ai.chat.bind(ai));
        const input = { messages: [{ role: "user" as const, content: "Ana here", name: "demo" }] };
        expect(await firstValueFrom(endpoint.call(input))).toEqual({ content: "ok" });
        expect(axios.post).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                messages: [{ role: "user", content: "[REDACTED] here", name: "demo" }],
            }),
            expect.any(Object)
        );
        expect(input.messages[0].content).toBe("Ana here");
    });

    it("routes the masked prompt through GeminiAI.chat", async () => {
        const data = { candidates: [], usageMetadata: {} };
        vi.mocked(axios.request).mockResolvedValueOnce({ data });
        const gemini = new GeminiAI({ apiKey: "offline" });
        const endpoint = new RedactingEndpoint(detector([span(5, 8)]), gemini.chat.bind(gemini));
        expect(await firstValueFrom(endpoint.call({ prompt: "Call Ana" }))).toEqual(data);
        const { data: body } = vi.mocked(axios.request).mock.calls[0][0];
        expect(JSON.parse(String(body)).contents[0].parts).toEqual([{ text: "Call [REDACTED]" }]);
    });

    it("unsubscribes the downstream Observable after the first requested value", async () => {
        const teardown = vi.fn();
        const endpoint = new RedactingEndpoint(
            detector(),
            () =>
                new Observable<string>((subscriber) => {
                    subscriber.next("first");
                    return teardown;
                })
        );
        expect(await firstValueFrom(endpoint.call({ prompt: "hi" }))).toBe("first");
        expect(teardown).toHaveBeenCalledOnce();
    });

    it("copies prompt, messages and settings before awaiting any detection", async () => {
        const input = {
            prompt: "Ana",
            messages: [{ content: "Bob here", role: "user" }],
            temperature: 0.2,
        };
        const result = firstValueFrom(detector([span(0, 3)]).redactChat(input));
        input.messages[0].content = "changed";
        expect(await result).toEqual({
            prompt: "[REDACTED]",
            messages: [{ content: "[REDACTED] here", role: "user" }],
            temperature: 0.2,
        });
    });

    it("never invokes the endpoint if detection fails on a later message", async () => {
        const send = vi
            .fn()
            .mockResolvedValueOnce({ Entities: [] })
            .mockRejectedValueOnce(new Error("Bob"));
        const invoke = vi.fn(async () => "unsafe");
        const endpoint = new RedactingEndpoint(new ComprehendRedactor({ send }), invoke);
        const result = endpoint.call({
            messages: [{ content: "hello" }, { content: "Bob" }, { content: "end" }],
        });
        await expect(firstValueFrom(result)).rejects.toThrow(/^Comprehend PII detection failed$/);
        expect(send).toHaveBeenCalledTimes(2);
        expect(invoke).not.toHaveBeenCalled();
    });

    it("aborts pending detection and ignores a late response after unsubscribe", async () => {
        let finish!: (value: { Entities: PiiEntity[] }) => void;
        let signal!: AbortSignal;
        const redactor = new ComprehendRedactor({
            send: (_, options) => {
                signal = options.abortSignal;
                return new Promise((resolve) => {
                    finish = resolve;
                });
            },
        });
        const invoke = vi.fn(async () => "unsafe");
        const subscription = new RedactingEndpoint(redactor, invoke)
            .call({ prompt: "Ana" })
            .subscribe();
        subscription.unsubscribe();
        expect(signal.aborted).toBe(true);
        finish({ Entities: [] });
        await Promise.resolve();
        expect(invoke).not.toHaveBeenCalled();
    });

    it("queues snapshots in order and forwards all Observable emissions", async () => {
        const source = new Subject<{ messages: { content: string }[] }>();
        const endpoint = new RedactingEndpoint(
            detector([span(0, 3)]),
            (input: { messages: { content: string }[] }) => of(input.messages[0].content, "end")
        );
        const result = firstValueFrom(source.pipe(endpoint.operator(), toArray()));
        const input = { messages: [{ content: "Ana 1" }] };
        source.next(input);
        input.messages[0].content = "Bob 2";
        source.next(input);
        input.messages[0].content = "changed";
        source.complete();
        expect(await result).toEqual(["[REDACTED] 1", "end", "[REDACTED] 2", "end"]);
    });
});
