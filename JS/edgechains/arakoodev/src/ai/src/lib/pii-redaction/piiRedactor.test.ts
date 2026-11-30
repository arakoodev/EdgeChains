// Tests for PIIRedactor (#290). Zero-dependency: run with
//   node --experimental-strip-types --test piiRedactor.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { PIIRedactor } from "./piiRedactor.ts";

test("redacts email, ssn, phone, credit card, ip, url via regex", () => {
    const r = new PIIRedactor().withRegexRedaction();
    const input =
        "Email a@b.com SSN 123-45-6789 phone 555-123-4567 card 4111 1111 1111 1111 ip 10.0.0.1 url https://x.io/p";
    const out = r.redact(input);
    assert.match(out.redacted, /\[EMAIL\]/);
    assert.match(out.redacted, /\[SSN\]/);
    assert.match(out.redacted, /\[PHONE\]/);
    assert.match(out.redacted, /\[CREDIT_CARD\]/);
    assert.match(out.redacted, /\[IP_ADDRESS\]/);
    assert.match(out.redacted, /\[URL\]/);
    assert.ok(!out.redacted.includes("a@b.com"));
    assert.ok(!out.redacted.includes("123-45-6789"));
    assert.equal(out.entities["[EMAIL]"], "a@b.com");
    assert.ok(out.types.includes("EMAIL"));
});

test("no redaction when regex not enabled", () => {
    const r = new PIIRedactor();
    const out = r.redact("contact a@b.com");
    assert.equal(out.redacted, "contact a@b.com");
    assert.equal(out.types.length, 0);
});

test("does not throw on empty / non-string input", () => {
    const r = new PIIRedactor().withRegexRedaction();
    assert.equal(r.redact("").redacted, "");
    // @ts-expect-error deliberately passing non-string
    assert.equal(r.redact(undefined).redacted, "");
});

test("withComprehend is a safe no-op without a client", async () => {
    const r = new PIIRedactor().withRegexRedaction().withComprehend();
    const out = await r.redactAsync("mail a@b.com");
    assert.match(out.redacted, /\[EMAIL\]/);
});

test("redactAsync swallows comprehend errors", async () => {
    const badClient = {
        async detectPiiEntities() {
            throw new Error("boom");
        },
    };
    const r = new PIIRedactor().withRegexRedaction().withComprehend(badClient);
    const out = await r.redactAsync("mail a@b.com");
    assert.match(out.redacted, /\[EMAIL\]/);
});

test("pipe chains redaction with an endpoint callback", async () => {
    const r = new PIIRedactor().withRegexRedaction();
    let seen = "";
    const result = await r.pipe(async (redacted) => {
        seen = redacted;
        return { ok: true };
    }, "send to a@b.com");
    assert.equal(result.ok, true);
    assert.match(seen, /\[EMAIL\]/);
    assert.ok(!seen.includes("a@b.com"));
});

test("methods are chainable (return this)", () => {
    const r = new PIIRedactor();
    assert.equal(r.withRegexRedaction(), r);
    assert.equal(r.withComprehend(), r);
});