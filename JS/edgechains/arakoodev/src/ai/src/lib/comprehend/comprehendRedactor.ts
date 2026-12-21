import axios from "axios";
import { createHash, createHmac } from "node:crypto";
import { applyRedactions } from "./redaction.js";
import type { PiiEntity, RedactionOptions, RedactionResult } from "./redaction.js";

export type { PiiEntity, RedactionOptions, RedactionRecord, RedactionResult } from "./redaction.js";
export { applyRedactions } from "./redaction.js";

export interface ComprehendPIIRedactorOptions extends RedactionOptions {
    /** AWS region for Comprehend. Defaults to AWS_REGION / AWS_DEFAULT_REGION, then us-east-1. */
    region?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
    /** Comprehend language code. Default "en". */
    languageCode?: string;
    /** Optional custom Comprehend-compatible client (e.g. a mock in tests). */
    client?: ComprehendClientLike;
    /** Override endpoint host for local testing/proxies. Default https://comprehend.<region>.amazonaws.com. */
    endpoint?: string;
}

export interface ComprehendClientLike {
    detectPiiEntities(input: { Text: string; LanguageCode: string; EntityTypes?: string[] }): Promise<{ Entities: PiiEntity[] }>;
}

export interface ChatMessageLike {
    role: string;
    content: string;
    name?: string;
    [key: string]: unknown;
}

export interface ChatOptionsLike {
    prompt?: string;
    messages?: ChatMessageLike[];
    [key: string]: unknown;
}

export interface ChatEndpointLike {
    chat(options: any): Promise<any>;
    streamedChat?(options: any): Promise<any>;
}

function sha256Hex(value: string): string {
    return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
    return createHmac("sha256", key).update(value, "utf8").digest();
}

/**
 * Minimal AWS Signature Version 4 signer for the Comprehend JSON 1.1 API.
 * Avoids adding the AWS SDK to the JS SDK's dependency tree.
 */
export function signComprehendRequest(args: {
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
    host: string;
    body: string;
    target: string;
    amzDate: string;
}): Record<string, string> {
    const { region, accessKeyId, secretAccessKey, sessionToken, host, body, target, amzDate } = args;
    const dateStamp = amzDate.slice(0, 8);
    const contentType = "application/x-amz-json-1.1";
    const payloadHash = sha256Hex(body);
    const headers: Record<string, string> = {
        "content-type": contentType,
        host,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
        "x-amz-target": target,
    };
    if (sessionToken) headers["x-amz-security-token"] = sessionToken;

    const signedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = signedHeaderNames.map((h) => `${h}:${headers[h].trim()}\n`).join("");
    const signedHeaders = signedHeaderNames.join(";");
    const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const credentialScope = `${dateStamp}/${region}/comprehend/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
    const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, "comprehend");
    const kSigning = hmac(kService, "aws4_request");
    const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

    return {
        ...headers,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
}

function defaultComprehendClient(options: ComprehendPIIRedactorOptions): ComprehendClientLike {
    const region = options.region || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
    const host = (options.endpoint || `https://comprehend.${region}.amazonaws.com`).replace(/^https?:\/\//, "").replace(/\/$/, "");
    const target = "Comprehend_20171127.DetectPiiEntities";
    return {
        async detectPiiEntities(input) {
            const accessKeyId = options.accessKeyId || process.env.AWS_ACCESS_KEY_ID || "";
            const secretAccessKey = options.secretAccessKey || process.env.AWS_SECRET_ACCESS_KEY || "";
            if (!accessKeyId || !secretAccessKey) {
                throw new Error(
                    "AWS credentials missing: set AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY or pass accessKeyId/secretAccessKey (or a custom client)."
                );
            }
            const body = JSON.stringify(input);
            const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
            const headers = signComprehendRequest({
                region,
                accessKeyId,
                secretAccessKey,
                sessionToken: options.sessionToken || process.env.AWS_SESSION_TOKEN,
                host,
                body,
                target,
                amzDate,
            });
            const response = await axios.post(options.endpoint || `https://${host}/`, body, {
                headers: { ...headers, "X-Amz-Target": target, "Content-Type": "application/x-amz-json-1.1" },
                transformRequest: [(data) => data],
            });
            return { Entities: (response.data?.Entities as PiiEntity[]) || [] };
        },
    };
}

/**
 * Redacts PII in prompts before they reach an LLM endpoint, using AWS Comprehend
 * DetectPiiEntities. Chainable with the existing JS SDK endpoint classes via
 * `redactor.wrap(endpoint)` or `withPiiRedaction(endpoint, redactor)`.
 */
export class ComprehendPIIRedactor {
    private readonly client: ComprehendClientLike;
    private readonly languageCode: string;
    private readonly options: ComprehendPIIRedactorOptions;

    constructor(options: ComprehendPIIRedactorOptions = {}) {
        this.options = options;
        this.languageCode = options.languageCode || "en";
        this.client = options.client || defaultComprehendClient(options);
    }

    async detectPiiEntities(text: string): Promise<PiiEntity[]> {
        const input: { Text: string; LanguageCode: string; EntityTypes?: string[] } = {
            Text: text,
            LanguageCode: this.languageCode,
        };
        if (this.options.entityTypes && this.options.entityTypes.length > 0) input.EntityTypes = this.options.entityTypes;
        const result = await this.client.detectPiiEntities(input);
        return result.Entities || [];
    }

    async redact(text: string): Promise<RedactionResult> {
        const entities = await this.detectPiiEntities(text);
        return applyRedactions(text, entities, {
            minScore: this.options.minScore,
            entityTypes: this.options.entityTypes,
            replacement: this.options.replacement,
        });
    }

    async redactMessages(messages: ChatMessageLike[] | undefined): Promise<ChatMessageLike[] | undefined> {
        if (!messages) return messages;
        const out: ChatMessageLike[] = [];
        for (const message of messages) {
            const content = message && typeof message.content === "string" ? (await this.redact(message.content)).text : message?.content;
            out.push({ ...message, content: content as string });
        }
        return out;
    }

    async redactChatOptions<T extends ChatOptionsLike>(options: T): Promise<T> {
        const copy: any = { ...options };
        if (typeof copy.prompt === "string") copy.prompt = (await this.redact(copy.prompt)).text;
        if (Array.isArray(copy.messages)) copy.messages = await this.redactMessages(copy.messages);
        return copy as T;
    }

    wrap<E extends ChatEndpointLike>(endpoint: E): RedactingEndpoint<E> {
        return new RedactingEndpoint(endpoint, this);
    }
}

/**
 * Wraps an existing endpoint (OpenAI, GeminiAI, LlamaAI, custom) so every prompt
 * and message content is redacted before the underlying chat/streamedChat call.
 * The wrapper keeps the same method names and can be re-wrapped to chain redactors.
 */
export class RedactingEndpoint<E extends ChatEndpointLike = ChatEndpointLike> {
    constructor(
        private readonly endpoint: E,
        private readonly redactor: ComprehendPIIRedactor
    ) {}

    async chat(options: any): Promise<any> {
        return this.endpoint.chat(await this.redactor.redactChatOptions(options || {}));
    }

    async streamedChat(options: any): Promise<any> {
        if (typeof this.endpoint.streamedChat !== "function") {
            throw new Error("Wrapped endpoint does not implement streamedChat");
        }
        return this.endpoint.streamedChat(await this.redactor.redactChatOptions(options || {}));
    }

    withRedaction(redactor: ComprehendPIIRedactor): RedactingEndpoint<RedactingEndpoint<E>> {
        return new RedactingEndpoint(this, redactor);
    }
}

export function withPiiRedaction<E extends ChatEndpointLike>(
    endpoint: E,
    redactorOrOptions: ComprehendPIIRedactor | ComprehendPIIRedactorOptions = {}
): RedactingEndpoint<E> {
    const redactor = redactorOrOptions instanceof ComprehendPIIRedactor ? redactorOrOptions : new ComprehendPIIRedactor(redactorOrOptions);
    return redactor.wrap(endpoint);
}
