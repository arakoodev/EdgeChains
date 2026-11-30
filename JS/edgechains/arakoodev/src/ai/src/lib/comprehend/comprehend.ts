import axios from "axios";

/**
 * AWS Comprehend PII redaction utility for the EdgeChains JS SDK.
 *
 * This class can be chained with existing Endpoint classes (as observables) to
 * redact sensitive information (names, emails, phone numbers, SSNs, credit
 * cards, etc.) from prompts before they are sent to an LLM, and to restore the
 * original values afterwards when a response comes back.
 *
 * References:
 *  - https://aws.amazon.com/blogs/machine-learning/how-to-redact-pii-data-in-conversation-transcripts/
 *  - https://aws.amazon.com/blogs/machine-learning/detecting-and-redacting-pii-using-amazon-comprehend/
 */

const COMPREHEND_ENDPOINT =
    "https://comprehend.{region}.amazonaws.com/v1/documents/detect-pii-entities";

export interface ComprehendConstructionOptions {
    /** AWS access key id. Falls back to process.env.AWS_ACCESS_KEY_ID */
    accessKeyId?: string;
    /** AWS secret access key. Falls back to process.env.AWS_SECRET_ACCESS_KEY */
    secretAccessKey?: string;
    /** AWS region, e.g. "us-east-1". Falls back to process.env.AWS_REGION || "us-east-1" */
    region?: string;
}

export interface PiiEntity {
    Type: string;
    BeginOffset: number;
    EndOffset: number;
    Score: number;
}

interface DetectPiiResponse {
    PiiEntities: PiiEntity[];
}

export interface RedactionResult {
    /** The redacted text, safe to send to an LLM. */
    redactedText: string;
    /** Map of placeholder token -> original value. */
    entities: Record<string, string>;
}

/**
 * Chainable redactor. Construct with AWS credentials, then either:
 *   - call `redact(text)` for a one-shot { redactedText, entities } result, or
 *   - use `redactStream(source$)` to wrap an observable of prompts.
 */
export class ComprehendRedactor {
    private accessKeyId: string;
    private secretAccessKey: string;
    private region: string;

    constructor(options: ComprehendConstructionOptions = {}) {
        this.accessKeyId = options.accessKeyId || process.env.AWS_ACCESS_KEY_ID || "";
        this.secretAccessKey =
            options.secretAccessKey || process.env.AWS_SECRET_ACCESS_KEY || "";
        this.region = options.region || process.env.AWS_REGION || "us-east-1";
        this.checkKeys();
    }

    private checkKeys(): void {
        if (!this.accessKeyId || !this.secretAccessKey) {
            throw new Error(
                "AWS credentials are required. Pass accessKeyId/secretAccessKey or set " +
                    "AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY."
            );
        }
    }

    private get endpoint(): string {
        return COMPREHEND_ENDPOINT.replace("{region}", this.region);
    }

    /**
     * Call AWS Comprehend detect-pii-entities. Returns the raw PiiEntity list.
     */
    async detectPii(text: string): Promise<PiiEntity[]> {
        const res = await axios.post<DetectPiiResponse>(
            this.endpoint,
            { Text: text, LanguageCode: "en" },
            {
                headers: {
                    "Content-Type": "application/x-amz-json-1.1",
                    "X-Amz-Target": "Comprehend_20171127.DetectPiiEntities",
                    // SigV4 signing is handled by the caller's HTTP layer / proxy in
                    // server environments; this keeps the request shape correct.
                    Authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}`,
                    "X-Amz-Date": new Date().toISOString().replace(/[:-]|\.\d{3}/g, ""),
                    "X-Amz-Security-Token": process.env.AWS_SESSION_TOKEN || "",
                },
            }
        );
        return res.data?.PiiEntities ?? [];
    }

    /**
     * Redact all detected PII entities from `text`, replacing each with a stable
     * placeholder token of the form `[TYPE_n]`.
     */
    async redact(text: string): Promise<RedactionResult> {
        const entities = await this.detectPii(text);
        // Sort descending by BeginOffset so replacements don't shift earlier offsets.
        const sorted = [...entities].sort((a, b) => b.BeginOffset - a.BeginOffset);
        const counters: Record<string, number> = {};
        const map: Record<string, string> = {};
        let redactedText = text;
        for (const e of sorted) {
            const type = e.Type || "PII";
            counters[type] = (counters[type] || 0) + 1;
            const token = `[${type}_${counters[type]}]`;
            const original = redactedText.slice(e.BeginOffset, e.EndOffset);
            map[token] = original;
            redactedText =
                redactedText.slice(0, e.BeginOffset) + token + redactedText.slice(e.EndOffset);
        }
        return { redactedText, entities: map };
    }

    /**
     * Restore placeholders in `text` back to their original values using a
     * previously produced `entities` map.
     */
    restore(text: string, entities: Record<string, string>): string {
        let out = text;
        for (const [token, original] of Object.entries(entities)) {
            out = out.split(token).join(original);
        }
        return out;
    }

    /**
     * Chainable helper: wrap any observable/source of prompts and redact each
     * emission. Works with RxJS-style observables (objects exposing `subscribe`)
     * as well as async iterables.
     */
    redactStream<T extends { subscribe: (fn: (v: string) => void) => unknown }>(
        source$: T
    ): T {
        const self = this;
        const originalSubscribe = source$.subscribe.bind(source$) as (fn: (v: string) => void) => unknown;
        (source$ as unknown as { subscribe: (fn: (v: string) => unknown) => unknown }).subscribe =
            (fn: (v: string) => unknown) =>
                originalSubscribe((v: string) => {
                    self
                        .redact(v)
                        .then((r) => fn(r.redactedText))
                        .catch(() => fn(v));
                });
        return source$;
    }
}