/**
 * Native jsonnet binding: redacts PII from { text } via Amazon Comprehend.
 * Falls back to a local regex-based demo redactor when AWS credentials are
 * absent, so the chain can be demonstrated end to end anywhere.
 */
module.exports = async function redactPII(input) {
    const text = typeof input === "string" ? input : input.text;
    const hasAws = process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY;
    if (hasAws) {
        const { ComprehendRedact } = require("@arakoodev/edgechains.js/ai");
        const redact = new ComprehendRedact({});
        return redact.redact(text);
    }
    // demo fallback: redact common PII shapes locally
    const patterns = [
        { type: "EMAIL", re: /[\w.+-]+@[\w-]+\.[\w.]+/g },
        { type: "CREDIT_CARD", re: /\b(?:\d[ -]*?){13,16}\b/g },
        { type: "SSN", re: /\b\d{3}-\d{2}-\d{4}\b/g },
        { type: "PHONE", re: /\+?1?[\s(]*\d{3}[\s).-]*\d{3}[\s.-]*\d{4}\b/g },
    ];
    let redacted = text;
    const entities = [];
    for (const { type, re } of patterns) {
        redacted = redacted.replace(re, (m, offset) => {
            entities.push({ type, match: m });
            return `[${type}]`;
        });
    }
    return { original: text, redacted, entities, mode: "local-demo-fallback" };
};
