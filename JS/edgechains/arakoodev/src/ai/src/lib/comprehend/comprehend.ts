import {
    ComprehendClient,
    DetectPiiEntitiesCommand,
    type PiiEntity,
} from "@aws-sdk/client-comprehend";

export interface ComprehendRedactOptions {
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
    region?: string;
    /** injected for tests; defaults to a real ComprehendClient */
    client?: Pick<ComprehendClient, "send">;
}

export interface RedactOptions {
    languageCode?: string;
    /** replacement token, e.g. "[PII]" — default masks per entity type: "[NAME]", "[EMAIL]" ... */
    replacement?: string;
    /** mask with the entity type label (default true) */
    maskByType?: boolean;
}

export interface RedactResult {
    original: string;
    redacted: string;
    entities: Array<{
        type: string;
        beginOffset: number;
        endOffset: number;
        score: number;
    }>;
}

export interface RedactionMessage {
    role: string;
    content: string;
    name?: string;
}

type NextHandler = (input: string) => Promise<unknown>;

/**
 * Chainable PII redaction for prompt pipelines, backed by Amazon Comprehend.
 *
 * Can be chained with the existing endpoint classes in three ways:
 *  - directly: `await redact.redact("text")` then pass the result onward
 *  - as an observable step: `redact.asObservable().subscribe(...)`
 *  - piped into the next endpoint: `redact.pipe(openAiPrompt)`
 */
export class ComprehendRedact {
    private client: Pick<ComprehendClient, "send">;

    constructor(options: ComprehendRedactOptions = {}) {
        this.client =
            options.client ??
            new ComprehendClient({
                region:
                    options.region ||
                    process.env.AWS_REGION ||
                    process.env.AWS_DEFAULT_REGION ||
                    "us-east-1",
                credentials:
                    options.accessKeyId && options.secretAccessKey
                        ? {
                              accessKeyId: options.accessKeyId,
                              secretAccessKey: options.secretAccessKey,
                              sessionToken: options.sessionToken,
                          }
                        : {
                              accessKeyId: process.env.AWS_ACCESS_KEY_ID || "",
                              secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "",
                              sessionToken: process.env.AWS_SESSION_TOKEN,
                          },
            });
    }

    /** Detect PII entities in a text. */
    async detectPII(text: string, languageCode = "en"): Promise<RedactResult["entities"]> {
        const out = await this.client.send(
            new DetectPiiEntitiesCommand({ Text: text, LanguageCode: languageCode as never })
        );
        return (out.Entities ?? []).map((e: PiiEntity) => ({
            type: String(e.Type),
            beginOffset: e.BeginOffset ?? 0,
            endOffset: e.EndOffset ?? 0,
            score: e.Score ?? 0,
        }));
    }

    /**
     * Redact every detected PII entity in the text. Entities are replaced
     * back-to-front so offsets stay valid.
     */
    async redact(text: string, options: RedactOptions = {}): Promise<RedactResult> {
        const entities = await this.detectPII(text, options.languageCode ?? "en");
        let redacted = text;
        const ordered = [...entities].sort((a, b) => b.beginOffset - a.beginOffset);
        for (const e of ordered) {
            const token =
                options.replacement ??
                (options.maskByType === false ? "[PII]" : `[${e.type}]`);
            redacted = redacted.slice(0, e.beginOffset) + token + redacted.slice(e.endOffset);
        }
        return { original: text, redacted, entities };
    }

    /** Redact the `content` of every message in a chat-style message list. */
    async redactMessages(
        messages: RedactionMessage[],
        options: RedactOptions = {}
    ): Promise<RedactionMessage[]> {
        return Promise.all(
            messages.map(async (m) => ({
                ...m,
                content: (await this.redact(m.content, options)).redacted,
            }))
        );
    }

    /**
     * Pipe the redaction into the next step of a chain: the handler receives
     * the redacted text and its return value is passed through.
     */
    pipe(next: NextHandler, options: RedactOptions = {}): (text: string) => Promise<unknown> {
        return async (text: string) => {
            const { redacted } = await this.redact(text, options);
            return next(redacted);
        };
    }

    /**
     * Minimal observable adapter so the class slots into observable-style
     * chains: feed texts with `push`, observers receive redacted results.
     */
    asObservable(options: RedactOptions = {}) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const observers: Array<(v: RedactResult) => unknown> = [];
        const self = this;
        return {
            subscribe(fn: (v: RedactResult) => unknown) {
                observers.push(fn);
                return {
                    unsubscribe() {
                        const i = observers.indexOf(fn);
                        if (i >= 0) observers.splice(i, 1);
                    },
                };
            },
            async push(text: string): Promise<RedactResult> {
                const result = await self.redact(text, options);
                for (const fn of observers) await fn(result);
                return result;
            },
        };
    }
}
