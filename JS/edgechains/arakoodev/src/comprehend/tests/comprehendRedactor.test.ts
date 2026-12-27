import assert from "node:assert/strict";
import test from "node:test";
import {
    ComprehendRedactor,
    buildAwsSigV4Headers,
    deduplicateSpans,
    splitTextByUtf8Bytes,
    withPiiRedaction,
} from "../src/lib/comprehendRedactor.ts";
import type { ComprehendClientLike, PiiEntity } from "../src/lib/comprehendRedactor.ts";

function makeRegexMockClient(): ComprehendClientLike {
    return {
        async detectPiiEntities({ Text }) {
            const entities: PiiEntity[] = [];
            for (const m of Text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
                entities.push({
                    Type: "EMAIL",
                    Score: 0.99,
                    BeginOffset: m.index!,
                    EndOffset: m.index! + m[0].length,
                });
            }
            for (const m of Text.matchAll(/\b\d{3}-\d{2}-\d{4}\b/g)) {
                entities.push({
                    Type: "SSN",
                    Score: 0.95,
                    BeginOffset: m.index!,
                    EndOffset: m.index! + m[0].length,
                });
            }
            for (const m of Text.matchAll(/\b555-\d{4}\b/g)) {
                entities.push({
                    Type: "PHONE",
                    Score: 0.42,
                    BeginOffset: m.index!,
                    EndOffset: m.index! + m[0].length,
                });
            }
            return { Entities: entities };
        },
    };
}

test("redacts PII entities with default [ENTITY_TYPE] masking and score threshold", async () => {
    const redactor = new ComprehendRedactor({
        client: makeRegexMockClient(),
        minScore: 0.5,
    });
    const input = "Contact alice@example.com or SSN 123-45-6789 (low-conf phone 555-0199).";
    const res = await redactor.redactText(input);

    assert.equal(res.redactedText, "Contact [EMAIL] or SSN [SSN] (low-conf phone 555-0199).");
    assert.equal(res.redactedCount, 2);
    assert.equal(res.entities.length, 2);
});

test("supports entityTypes allowlist, asterisks mode, and custom mask callback", async () => {
    const onlyEmail = new ComprehendRedactor({
        client: makeRegexMockClient(),
        entityTypes: ["EMAIL"],
        maskMode: "asterisks",
    });
    const r1 = await onlyEmail.redactText("Email bob@test.io and SSN 123-45-6789");
    assert.equal(r1.redactedText, "Email *********** and SSN 123-45-6789");

    const custom = new ComprehendRedactor({
        client: makeRegexMockClient(),
        maskMode: (ent, raw) => `<REDACTED:${ent.Type}:${raw.length}>`,
    });
    const r2 = await custom.redactText("bob@test.io");
    assert.equal(r2.redactedText, "<REDACTED:EMAIL:11>");
});

test("splits >5,000-byte UTF-8 prompts cleanly and remaps offsets accurately", async () => {
    const prefix = "🔒 ".repeat(1500); // > 6,000 UTF-8 bytes with multi-byte emoji
    const full = `${prefix}Reach us at founder@edgechains.dev today.`;
    const chunks = splitTextByUtf8Bytes(full, 2000);
    assert.ok(chunks.length >= 3);
    for (const c of chunks) {
        assert.ok(Buffer.byteLength(c.text, "utf8") <= 2000);
    }

    const redactor = new ComprehendRedactor({
        client: makeRegexMockClient(),
        maxChunkBytes: 2000,
    });
    const res = await redactor.redactText(full);
    assert.ok(res.redactedText.endsWith("Reach us at [EMAIL] today."));
    assert.equal(res.redactedCount, 1);
});

test("deduplicateSpans keeps non-overlapping highest-confidence spans", () => {
    const spans: PiiEntity[] = [
        { Type: "NAME", Score: 0.7, BeginOffset: 0, EndOffset: 10 },
        { Type: "EMAIL", Score: 0.99, BeginOffset: 0, EndOffset: 15 },
        { Type: "PHONE", Score: 0.9, BeginOffset: 20, EndOffset: 28 },
    ];
    const dedup = deduplicateSpans(spans);
    assert.equal(dedup.length, 2);
    assert.equal(dedup[0].Type, "EMAIL");
    assert.equal(dedup[1].Type, "PHONE");
});

test("withPiiRedaction chains cleanly with Endpoint.chat without mutating caller options", async () => {
    const receivedPayloads: any[] = [];
    const fakeOpenAI = {
        async chat(opts: any) {
            receivedPayloads.push(opts);
            return { content: `echo:${opts.prompt ?? opts.messages?.[0]?.content}` };
        },
    };
    const redactor = new ComprehendRedactor({ client: makeRegexMockClient() });
    const safeOpenAI = withPiiRedaction(fakeOpenAI, redactor);

    const callerOpts = {
        prompt: "Send invoice to cfo@acme.org",
        messages: [{ role: "user", content: "My SSN is 123-45-6789" }],
    };
    const out = await safeOpenAI.chat(callerOpts);

    assert.equal(out.content, "echo:Send invoice to [EMAIL]");
    assert.equal(receivedPayloads[0].messages[0].content, "My SSN is [SSN]");
    // Caller object remains untouched
    assert.equal(callerOpts.prompt, "Send invoice to cfo@acme.org");
    assert.equal(callerOpts.messages[0].content, "My SSN is 123-45-6789");
});

test("buildAwsSigV4Headers signs Comprehend DetectPiiEntities HTTP requests cleanly", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
            JSON.stringify({
                Entities: [{ Type: "EMAIL", Score: 0.98, BeginOffset: 5, EndOffset: 18 }],
            }),
            { status: 200, headers: { "Content-Type": "application/x-amz-json-1.1" } }
        );
    }) as typeof fetch;

    const redactor = new ComprehendRedactor({
        region: "us-west-2",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        fetchImpl: mockFetch,
    });
    const res = await redactor.redactText("Mail a@example.com now");

    assert.equal(capturedUrl, "https://comprehend.us-west-2.amazonaws.com/");
    assert.equal(capturedHeaders["X-Amz-Target"], "Comprehend_20171127.DetectPiiEntities");
    assert.ok(capturedHeaders.Authorization.startsWith("AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/"));
    assert.equal(res.redactedText, "Mail [EMAIL] now");
    assert.ok(
        buildAwsSigV4Headers({
            host: "comprehend.us-east-1.amazonaws.com",
            region: "us-east-1",
            service: "comprehend",
            target: "Comprehend_20171127.DetectPiiEntities",
            body: "{}",
            accessKeyId: "AKIAIOSFODNN7EXAMPLE",
            secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            now: new Date("2026-12-25T00:00:00Z"),
        }).Authorization.includes("20261225/us-east-1/comprehend/aws4_request")
    );
});
