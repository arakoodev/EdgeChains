import test from "node:test";
import assert from "node:assert/strict";
import { registerComprehendTsLoader } from "./tsLoader.mjs";

registerComprehendTsLoader();

const {
    AWSComprehend,
    AWSComprehendPiiRedactor,
    RedactionMiddleware,
    redactPiiOperator,
    applyRedactions,
    filterEntities,
    mergeOverlappingEntities,
} = await import("../lib/comprehend/index.ts");

function makeMockClient(resolver) {
    const calls = [];
    return {
        calls,
        client: {
            async send(command) {
                calls.push(command);
                const text = command?.input?.Text ?? "";
                const entities = typeof resolver === "function" ? await resolver(text, command) : resolver;
                return { Entities: entities };
            },
        },
    };
}

function makeRedactor(resolver, options = {}) {
    const mock = makeMockClient(resolver);
    const redactor = new AWSComprehendPiiRedactor({
        client: mock.client,
        commandFactory: (input) => ({ input }),
        ...options,
    });
    return { redactor, calls: mock.calls };
}

test("AWSComprehend alias points to AWSComprehendPiiRedactor", () => {
    assert.equal(AWSComprehend, AWSComprehendPiiRedactor);
});

test("single text redaction replaces EMAIL and PHONE with placeholders", async () => {
    const text = "Contact alice@example.com or 555-123-4567 today.";
    const { redactor, calls } = makeRedactor([
        { Type: "EMAIL", Score: 0.99, BeginOffset: 8, EndOffset: 25 },
        { Type: "PHONE", Score: 0.95, BeginOffset: 29, EndOffset: 41 },
    ]);

    const res = await redactor.redactText(text);
    assert.equal(res.redactedText, "Contact [EMAIL] or [PHONE] today.");
    assert.equal(res.originalText, text);
    assert.equal(res.redactedCount, 2);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { input: { Text: text, LanguageCode: "en" } });
});

test("multi-turn transcript redaction preserves metadata and aggregates count", async () => {
    const { redactor } = makeRedactor((text) => {
        if (text.includes("bob@corp.io")) {
            const start = text.indexOf("bob@corp.io");
            return [{ Type: "EMAIL", Score: 0.98, BeginOffset: start, EndOffset: start + 11 }];
        }
        if (text.includes("415-555-0199")) {
            const start = text.indexOf("415-555-0199");
            return [{ Type: "PHONE", Score: 0.92, BeginOffset: start, EndOffset: start + 12 }];
        }
        return [];
    });

    const transcript = [
        { role: "user", name: "bob", content: "My email is bob@corp.io" },
        { role: "assistant", content: "Noted, no PII here." },
        { role: "user", content: "Call me at 415-555-0199" },
    ];

    const res = await redactor.redactTranscript(transcript);
    assert.equal(res.totalRedacted, 2);
    assert.deepEqual(res.redactedMessages, [
        { role: "user", name: "bob", content: "My email is [EMAIL]" },
        { role: "assistant", content: "Noted, no PII here." },
        { role: "user", content: "Call me at [PHONE]" },
    ]);
    assert.equal(res.messages[0].content, "My email is bob@corp.io");
});

test("confidence threshold defaults to 0.5 and supports custom threshold", async () => {
    const text = "Alice a@b.co 123-45-6789";
    const entities = [
        { Type: "NAME", Score: 0.49, BeginOffset: 0, EndOffset: 5 },
        { Type: "EMAIL", Score: 0.5, BeginOffset: 6, EndOffset: 12 },
        { Type: "SSN", Score: 0.91, BeginOffset: 13, EndOffset: 24 },
    ];

    const { redactor: defRedactor } = makeRedactor(entities);
    const defRes = await defRedactor.redactText(text);
    assert.equal(defRes.redactedText, "Alice [EMAIL] [SSN]");

    const { redactor: strictRedactor } = makeRedactor(entities, { confidenceThreshold: 0.85 });
    const strictRes = await strictRedactor.redactText(text);
    assert.equal(strictRes.redactedText, "Alice a@b.co [SSN]");
});

test("entityTypes allowlist filters redaction targets and supports ALL", async () => {
    const text = "alice@example.com 555-000-1111";
    const entities = [
        { Type: "EMAIL", Score: 0.99, BeginOffset: 0, EndOffset: 17 },
        { Type: "PHONE", Score: 0.99, BeginOffset: 18, EndOffset: 30 },
    ];

    const { redactor: emailOnly } = makeRedactor(entities, { entityTypes: ["EMAIL"] });
    const resEmail = await emailOnly.redactText(text);
    assert.equal(resEmail.redactedText, "[EMAIL] 555-000-1111");

    const { redactor: allTypes } = makeRedactor(entities, { entityTypes: ["ALL"] });
    const resAll = await allTypes.redactText(text);
    assert.equal(resAll.redactedText, "[EMAIL] [PHONE]");
});

test("supports mask mode, custom maskChar, and custom formatter function", async () => {
    const text = "Pin 1234 mail a@b.co";
    const entities = [
        { Type: "PIN", Score: 0.9, BeginOffset: 4, EndOffset: 8 },
        { Type: "EMAIL", Score: 0.9, BeginOffset: 14, EndOffset: 20 },
    ];

    const { redactor: masked } = makeRedactor(entities, { maskMode: "mask", maskChar: "#" });
    assert.equal((await masked.redactText(text)).redactedText, "Pin #### mail ######");

    const { redactor: custom } = makeRedactor(entities, {
        maskMode: (entity, orig) => `<${entity.Type}:${orig.length}>`,
    });
    assert.equal((await custom.redactText(text)).redactedText, "Pin <PIN:4> mail <EMAIL:6>");
});

test("empty, whitespace-only, and no-PII text pass through without error", async () => {
    const { redactor, calls } = makeRedactor([]);
    const emptyRes = await redactor.redactText("");
    const wsRes = await redactor.redactText("   \n\t ");
    const cleanRes = await redactor.redactText("Hello world!");

    assert.equal(emptyRes.redactedText, "");
    assert.equal(emptyRes.redactedCount, 0);
    assert.equal(wsRes.redactedText, "   \n\t ");
    assert.equal(cleanRes.redactedText, "Hello world!");
    assert.equal(cleanRes.redactedCount, 0);
    assert.equal(calls.length, 1);
});

test("handles unsorted, overlapping, duplicate, and out-of-bounds offsets safely", () => {
    const text = "0123456789ABCDEF";
    const entities = [
        { Type: "PHONE", Score: 0.7, BeginOffset: 10, EndOffset: 14 },
        { Type: "SSN", Score: 0.95, BeginOffset: 12, EndOffset: 200 },
        { Type: "NAME", Score: 0.8, BeginOffset: 2, EndOffset: 5 },
        { Type: "EMAIL", Score: 0.9, BeginOffset: -5, EndOffset: 4 },
        { Type: "BAD", Score: 0.99, BeginOffset: 7, EndOffset: 7 },
        { Type: "BAD2", Score: 0.99, BeginOffset: 9, EndOffset: 6 },
    ];

    const filtered = filterEntities(entities, text.length);
    assert.equal(filtered.length, 4);
    const merged = mergeOverlappingEntities(filtered);
    assert.equal(merged.length, 2);

    const { redactedText, appliedEntities } = applyRedactions(text, entities);
    assert.equal(appliedEntities.length, 2);
    assert.equal(redactedText, "[EMAIL]56789[SSN]");
});

test("chain() passes redacted prompt and result metadata to callback", async () => {
    const { redactor } = makeRedactor([
        { Type: "EMAIL", Score: 0.99, BeginOffset: 5, EndOffset: 16 },
    ]);

    const output = await redactor.chain("Mail a@b.example now", (safePrompt, result) => ({
        safePrompt,
        count: result.redactedCount,
    }));

    assert.deepEqual(output, { safePrompt: "Mail [EMAIL] now", count: 1 });
});

test("chainEndpoint() and RedactionMiddleware wrap prompt and messages endpoints", async () => {
    const received = [];
    const endpoint = {
        label: "mock-openai",
        async chat(opts) {
            received.push(opts);
            return { content: "ok" };
        },
    };

    const { redactor } = makeRedactor((text) => {
        const idx = text.indexOf("alice@example.com");
        return idx >= 0
            ? [{ Type: "EMAIL", Score: 0.97, BeginOffset: idx, EndOffset: idx + 17 }]
            : [];
    });

    await redactor.chainEndpoint(endpoint, { prompt: "Hi alice@example.com" });
    const wrapped = new RedactionMiddleware(redactor).wrap(endpoint);
    assert.equal(wrapped.label, "mock-openai");
    await wrapped.chat({
        messages: [
            { role: "user", content: "Send invoice to alice@example.com" },
            { role: "assistant", content: "Will do." },
        ],
    });

    assert.equal(received[0].prompt, "Hi [EMAIL]");
    assert.equal(received[1].messages[0].content, "Send invoice to [EMAIL]");
    assert.equal(received[1].messages[1].content, "Will do.");
});

test("toObservable() emits redacted result, completes, and propagates errors", async () => {
    const { redactor } = makeRedactor([
        { Type: "SSN", Score: 0.99, BeginOffset: 4, EndOffset: 15 },
    ]);

    const emitted = [];
    await new Promise((resolve, reject) => {
        redactor.toObservable("SSN 123-45-6789").subscribe({
            next: (v) => emitted.push(v),
            error: reject,
            complete: resolve,
        });
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].redactedText, "SSN [SSN]");

    const failing = new AWSComprehendPiiRedactor({
        client: {
            async send() {
                throw new Error("Comprehend throttled");
            },
        },
        commandFactory: (input) => ({ input }),
    });

    const err = await new Promise((resolve) => {
        failing.toObservable("secret 123-45-6789").subscribe({
            next: () => resolve(new Error("Should not emit")),
            error: resolve,
        });
    });
    assert.equal(err.message, "Comprehend throttled");
});

test("redactPiiOperator() / asOperator() chains over observable string streams", async () => {
    const { redactor } = makeRedactor((text) => {
        const idx = text.indexOf("555-111-2222");
        return idx >= 0
            ? [{ Type: "PHONE", Score: 0.96, BeginOffset: idx, EndOffset: idx + 12 }]
            : [];
    });

    const source$ = {
        subscribe(observer) {
            observer.next?.("Call 555-111-2222");
            observer.next?.("No secrets here");
            observer.complete?.();
            return { unsubscribe() {} };
        },
    };

    const results = [];
    await new Promise((resolve, reject) => {
        redactPiiOperator(redactor)(source$).subscribe({
            next: (val) => results.push(val.redactedText),
            error: reject,
            complete: resolve,
        });
    });

    assert.deepEqual(results, ["Call [PHONE]", "No secrets here"]);

    const opResults = [];
    await new Promise((resolve, reject) => {
        redactor.asOperator()(source$).subscribe({
            next: (val) => opResults.push(val.redactedText),
            error: reject,
            complete: resolve,
        });
    });
    assert.deepEqual(opResults, ["Call [PHONE]", "No secrets here"]);
});

test("handles undefined Entities response gracefully and supports unsubscribe", async () => {
    const redactor = new AWSComprehendPiiRedactor({
        client: {
            async send() {
                return {};
            },
        },
        commandFactory: (input) => ({ input }),
    });
    const res = await redactor.redactText("Some benign text");
    assert.equal(res.redactedText, "Some benign text");
    assert.equal(res.redactedCount, 0);

    let called = false;
    const slowRedactor = new AWSComprehendPiiRedactor({
        client: {
            async send() {
                await new Promise((r) => setTimeout(r, 25));
                return { Entities: [] };
            },
        },
        commandFactory: (input) => ({ input }),
    });
    const sub = slowRedactor.toObservable("delayed text").subscribe({
        next: () => {
            called = true;
        },
    });
    sub.unsubscribe();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(called, false);
});
