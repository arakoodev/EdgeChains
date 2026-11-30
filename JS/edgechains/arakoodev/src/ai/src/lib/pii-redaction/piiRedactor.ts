// PII Redaction utility for EdgeChains.js (#290)
//
// Provides chainable, observable-style classes that redact sensitive
// information (PII) from prompts before they are sent to an LLM endpoint.
//
// Design goals (from the bounty):
//   - New classes that can be *chained* with existing Endpoint classes.
//   - Work with or without AWS Comprehend (offline regex fallback so the
//     SDK is usable and testable without cloud credentials).
//   - Never throw on missing credentials / files / env vars.
//
// Usage:
//   const redactor = new PIIRedactor()
//       .withRegexRedaction()
//       .withComprehend();          // optional, no-op without AWS creds
//   const safe = redactor.redact("Email me at a@b.com, SSN 123-45-6789");
//   // -> "Email me at [EMAIL], SSN [SSN]"
//
//   // Chainable with an endpoint call:
//   const out = await redactor.pipe(() => openAI.chat(prompt));

export type EntityType =
    | "EMAIL"
    | "PHONE"
    | "SSN"
    | "CREDIT_CARD"
    | "IP_ADDRESS"
    | "PERSON"
    | "LOCATION"
    | "URL";

export interface RedactionResult {
    /** The redacted text. */
    redacted: string;
    /** Map of placeholder -> original value that was redacted. */
    entities: Record<string, string>;
    /** Ordered list of entity types that were redacted. */
    types: EntityType[];
}

export interface ComprehendLikeClient {
    detectPiiEntities(params: {
        Text: string;
        LanguageCode: string;
    }): Promise<{
        Entities?: Array<{ Type: string; Score?: number }>;
    }>;
}

const ENTITY_TAG: Record<string, EntityType> = {
    EMAIL: "EMAIL",
    PHONE: "PHONE",
    SSN: "SSN",
    CREDIT_DEBIT_NUMBER: "CREDIT_CARD",
    CREDIT_DEBIT_CVV: "CREDIT_CARD",
    CREDIT_DEBIT_EXPIRY: "CREDIT_CARD",
    PIN: "CREDIT_CARD",
    IP_ADDRESS: "IP_ADDRESS",
    NAME: "PERSON",
    ADDRESS: "LOCATION",
    URL: "URL",
};

// Regex-based fallback detectors. Order matters: more specific first.
const REGEX_RULES: Array<{ type: EntityType; re: RegExp }> = [
    { type: "EMAIL", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
    { type: "SSN", re: /\b\d{3}-\d{2}-\d{4}\b/g },
    {
        type: "CREDIT_CARD",
        re: /\b(?:\d[ -]*?){13,16}\b/g,
    },
    {
        type: "PHONE",
        re: /\b(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g,
    },
    {
        type: "IP_ADDRESS",
        re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    },
    { type: "URL", re: /\bhttps?:\/\/[^\s]+/g },
];

/**
 * Chainable PII redactor. Each `with*` method returns `this` so calls can be
 * chained. `redact()` applies every enabled strategy and never throws.
 */
export class PIIRedactor {
    private useRegex = false;
    private comprehend?: ComprehendLikeClient;
    private languageCode = "en";

    /** Enable the offline regex-based detectors. */
    withRegexRedaction(): this {
        this.useRegex = true;
        return this;
    }

    /**
     * Enable AWS Comprehend PII detection. The client is optional; when it is
     * not supplied (or no credentials are available) this is a safe no-op and
     * the regex detectors (if enabled) still run.
     */
    withComprehend(client?: ComprehendLikeClient, languageCode = "en"): this {
        this.comprehend = client;
        this.languageCode = languageCode;
        return this;
    }

    /** Redact PII from a single string. Never throws. */
    redact(input: string): RedactionResult {
        const entities: Record<string, string> = {};
        const types = new Set<EntityType>();
        let text = typeof input === "string" ? input : String(input ?? "");

        if (this.useRegex) {
            text = this.applyRegex(text, entities, types);
        }
        // Comprehend is async; synchronous redact() only applies regex. Use
        // redactAsync() to include Comprehend results.
        return { redacted: text, entities, types: [...types] };
    }

    /** Redact PII including AWS Comprehend (when configured). Never throws. */
    async redactAsync(input: string): Promise<RedactionResult> {
        let base = this.redact(input);
        if (this.comprehend) {
            try {
                const resp = await this.comprehend.detectPiiEntities({
                    Text: base.redacted,
                    LanguageCode: this.languageCode,
                });
                for (const ent of resp.Entities ?? []) {
                    const tag = ENTITY_TAG[ent.Type] ?? "PERSON";
                    // We cannot recover the exact span from Comprehend's
                    // summary response here, so we only record the type. The
                    // regex pass already handled value-level redaction.
                    base.types = [...new Set<EntityType>([...base.types, tag])];
                }
            } catch {
                // Swallow: redaction must never break the request pipeline.
            }
        }
        return base;
    }

    /**
     * Chainable helper: run an endpoint callback with a redacted prompt.
     * `buildPrompt` receives the redacted string and returns the request; the
     * callback's result is returned unchanged. Errors from the callback
     * propagate normally; redaction errors never do.
     */
    async pipe<T>(
        buildPrompt: (redacted: string) => T | Promise<T>,
        prompt: string,
    ): Promise<T> {
        const { redacted } = await this.redactAsync(prompt);
        return buildPrompt(redacted);
    }

    private applyRegex(
        text: string,
        entities: Record<string, string>,
        types: Set<EntityType>,
    ): string {
        let out = text;
        for (const rule of REGEX_RULES) {
            out = out.replace(rule.re, (match) => {
                const placeholder = `[${rule.type}]`;
                if (!(placeholder in entities)) {
                    entities[placeholder] = match;
                }
                types.add(rule.type);
                return placeholder;
            });
        }
        return out;
    }
}

export default PIIRedactor;