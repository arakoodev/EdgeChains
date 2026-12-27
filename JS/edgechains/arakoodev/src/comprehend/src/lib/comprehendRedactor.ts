import crypto from "node:crypto";

export interface PiiEntity {
    Type: string;
    Score: number;
    BeginOffset: number;
    EndOffset: number;
}

export interface DetectPiiResponse {
    Entities?: PiiEntity[];
}

export interface ComprehendClientLike {
    detectPiiEntities(input: { Text: string; LanguageCode: string }): Promise<DetectPiiResponse>;
}

export type MaskMode = "entity_type" | "asterisks" | ((entity: PiiEntity, raw: string) => string);

export interface ComprehendRedactorOptions {
    region?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
    languageCode?: string;
    minScore?: number;
    entityTypes?: string[];
    maskMode?: MaskMode;
    maxChunkBytes?: number;
    client?: ComprehendClientLike;
    fetchImpl?: typeof fetch;
}

export interface RedactionResult {
    redactedText: string;
    entities: PiiEntity[];
    originalLength: number;
    redactedCount: number;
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

export interface ChainableEndpointLike {
    chat?: (options: any) => Promise<any>;
    chatWithFunction?: (options: any) => Promise<any>;
    zodSchemaResponse?: (options: any) => Promise<any>;
    [key: string]: any;
}

const DEFAULT_MAX_CHUNK_BYTES = 4800; // AWS Comprehend DetectPiiEntities hard limit is 5,000 UTF-8 bytes

function sha256Hex(data: string): string {
    return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
    return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

export function buildAwsSigV4Headers(params: {
    host: string;
    region: string;
    service: string;
    target: string;
    body: string;
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
    now?: Date;
}): Record<string, string> {
    const now = params.now ?? new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(params.body);

    const baseHeaders: Record<string, string> = {
        "content-type": "application/x-amz-json-1.1",
        host: params.host,
        "x-amz-date": amzDate,
        "x-amz-target": params.target,
    };
    if (params.sessionToken) {
        baseHeaders["x-amz-security-token"] = params.sessionToken;
    }

    const sortedKeys = Object.keys(baseHeaders).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${baseHeaders[k].trim()}\n`).join("");
    const signedHeaders = sortedKeys.join(";");
    const canonicalRequest = [
        "POST",
        "/",
        "",
        canonicalHeaders,
        signedHeaders,
        payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${params.region}/${params.service}/aws4_request`;
    const stringToSign = [
        "AWS4-HMAC-SHA256",
        amzDate,
        credentialScope,
        sha256Hex(canonicalRequest),
    ].join("\n");

    const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, params.region);
    const kService = hmacSha256(kRegion, params.service);
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

    const headers: Record<string, string> = {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Date": amzDate,
        "X-Amz-Target": params.target,
        Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    if (params.sessionToken) {
        headers["X-Amz-Security-Token"] = params.sessionToken;
    }
    return headers;
}

export interface TextChunk {
    text: string;
    startOffset: number; // UTF-16 code unit offset in original string
}

export function splitTextByUtf8Bytes(text: string, maxBytes: number = DEFAULT_MAX_CHUNK_BYTES): TextChunk[] {
    if (!text) return [];
    if (Buffer.byteLength(text, "utf8") <= maxBytes) {
        return [{ text, startOffset: 0 }];
    }

    const chunks: TextChunk[] = [];
    let start = 0;

    while (start < text.length) {
        let end = start;
        let bytes = 0;
        let lastWhitespaceEnd = -1;

        while (end < text.length) {
            const cp = text.codePointAt(end)!;
            const charLen = cp > 0xffff ? 2 : 1;
            const ch = text.slice(end, end + charLen);
            const chBytes = Buffer.byteLength(ch, "utf8");
            if (bytes + chBytes > maxBytes) {
                break;
            }
            bytes += chBytes;
            end += charLen;
            if (ch === " " || ch === "\n" || ch === "\t") {
                lastWhitespaceEnd = end;
            }
        }

        if (end === start) {
            // Single character exceeds maxBytes; force progress
            const cp = text.codePointAt(start)!;
            end = start + (cp > 0xffff ? 2 : 1);
        } else if (end < text.length && lastWhitespaceEnd > start) {
            end = lastWhitespaceEnd;
        }

        chunks.push({ text: text.slice(start, end), startOffset: start });
        start = end;
    }

    return chunks;
}

export function deduplicateSpans(entities: PiiEntity[]): PiiEntity[] {
    if (entities.length <= 1) return [...entities];
    // Sort by BeginOffset asc, then higher Score / wider span first
    const sorted = [...entities].sort((a, b) => {
        if (a.BeginOffset !== b.BeginOffset) return a.BeginOffset - b.BeginOffset;
        if (b.Score !== a.Score) return b.Score - a.Score;
        return (b.EndOffset - b.BeginOffset) - (a.EndOffset - a.BeginOffset);
    });

    const kept: PiiEntity[] = [];
    for (const ent of sorted) {
        const prev = kept[kept.length - 1];
        if (!prev || ent.BeginOffset >= prev.EndOffset) {
            kept.push(ent);
        } else if (ent.Score > prev.Score && ent.EndOffset > prev.EndOffset) {
            kept[kept.length - 1] = ent;
        }
    }
    return kept;
}

export class ComprehendRedactor {
    private readonly region: string;
    private readonly accessKeyId: string;
    private readonly secretAccessKey: string;
    private readonly sessionToken?: string;
    private readonly languageCode: string;
    private readonly minScore: number;
    private readonly entityTypes?: Set<string>;
    private readonly maskMode: MaskMode;
    private readonly maxChunkBytes: number;
    private readonly client?: ComprehendClientLike;
    private readonly fetchImpl: typeof fetch;

    constructor(options: ComprehendRedactorOptions = {}) {
        this.region = options.region || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
        this.accessKeyId = options.accessKeyId || process.env.AWS_ACCESS_KEY_ID || "";
        this.secretAccessKey = options.secretAccessKey || process.env.AWS_SECRET_ACCESS_KEY || "";
        this.sessionToken = options.sessionToken || process.env.AWS_SESSION_TOKEN;
        this.languageCode = options.languageCode || "en";
        this.minScore = options.minScore ?? 0.5;
        this.entityTypes = options.entityTypes ? new Set(options.entityTypes.map((t) => t.toUpperCase())) : undefined;
        this.maskMode = options.maskMode ?? "entity_type";
        this.maxChunkBytes = Math.min(options.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES, 4950);
        this.client = options.client;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    private async detectChunk(text: string): Promise<PiiEntity[]> {
        if (this.client) {
            const resp = await this.client.detectPiiEntities({
                Text: text,
                LanguageCode: this.languageCode,
            });
            return resp.Entities ?? [];
        }

        if (!this.accessKeyId || !this.secretAccessKey) {
            throw new Error(
                "AWS credentials missing. Provide accessKeyId/secretAccessKey, set AWS_ACCESS_KEY_ID & AWS_SECRET_ACCESS_KEY, or pass a custom Comprehend client."
            );
        }

        const host = `comprehend.${this.region}.amazonaws.com`;
        const body = JSON.stringify({ Text: text, LanguageCode: this.languageCode });
        const headers = buildAwsSigV4Headers({
            host,
            region: this.region,
            service: "comprehend",
            target: "Comprehend_20171127.DetectPiiEntities",
            body,
            accessKeyId: this.accessKeyId,
            secretAccessKey: this.secretAccessKey,
            sessionToken: this.sessionToken,
        });

        const response = await this.fetchImpl(`https://${host}/`, {
            method: "POST",
            headers,
            body,
        });
        if (!response.ok) {
            const detail = await response.text().catch(() => "");
            throw new Error(`AWS Comprehend DetectPiiEntities failed (${response.status}): ${detail}`);
        }
        const data = (await response.json()) as DetectPiiResponse;
        return data.Entities ?? [];
    }

    private formatReplacement(entity: PiiEntity, raw: string): string {
        if (typeof this.maskMode === "function") {
            return this.maskMode(entity, raw);
        }
        if (this.maskMode === "asterisks") {
            return "*".repeat(Math.max(4, raw.length));
        }
        return `[${entity.Type}]`;
    }

    async redactText(text: string): Promise<RedactionResult> {
        if (!text) {
            return { redactedText: text, entities: [], originalLength: 0, redactedCount: 0 };
        }

        const chunks = splitTextByUtf8Bytes(text, this.maxChunkBytes);
        const allEntities: PiiEntity[] = [];

        for (const chunk of chunks) {
            const detected = await this.detectChunk(chunk.text);
            for (const ent of detected) {
                if (ent.Score < this.minScore) continue;
                if (this.entityTypes && !this.entityTypes.has(ent.Type.toUpperCase())) continue;
                allEntities.push({
                    ...ent,
                    BeginOffset: ent.BeginOffset + chunk.startOffset,
                    EndOffset: ent.EndOffset + chunk.startOffset,
                });
            }
        }

        const merged = deduplicateSpans(allEntities);
        if (merged.length === 0) {
            return { redactedText: text, entities: [], originalLength: text.length, redactedCount: 0 };
        }

        let out = "";
        let cursor = 0;
        for (const ent of merged) {
            const begin = Math.max(cursor, Math.min(ent.BeginOffset, text.length));
            const end = Math.max(begin, Math.min(ent.EndOffset, text.length));
            out += text.slice(cursor, begin);
            out += this.formatReplacement(ent, text.slice(begin, end));
            cursor = end;
        }
        out += text.slice(cursor);

        return {
            redactedText: out,
            entities: merged,
            originalLength: text.length,
            redactedCount: merged.length,
        };
    }

    async redactChatOptions<T extends ChatOptionsLike>(options: T): Promise<T> {
        const cloned: T = { ...options };
        if (typeof cloned.prompt === "string") {
            cloned.prompt = (await this.redactText(cloned.prompt)).redactedText;
        }
        if (Array.isArray(cloned.messages)) {
            cloned.messages = await Promise.all(
                cloned.messages.map(async (m) => ({
                    ...m,
                    content: typeof m.content === "string" ? (await this.redactText(m.content)).redactedText : m.content,
                }))
            );
        }
        return cloned;
    }

    /**
     * Composable async/observable-friendly operator that redacts string prompts or chat option payloads.
     */
    asOperator() {
        return async <T extends string | ChatOptionsLike>(input: T): Promise<T> => {
            if (typeof input === "string") {
                return (await this.redactText(input)).redactedText as T;
            }
            return this.redactChatOptions(input);
        };
    }
}

/**
 * Wraps any EdgeChains AI Endpoint (OpenAI, GeminiAI, LlamaAI) so prompts and messages
 * are automatically PII-redacted via AWS Comprehend before dispatch.
 */
export function withPiiRedaction<T extends ChainableEndpointLike>(
    endpoint: T,
    redactor: ComprehendRedactor
): T {
    return new Proxy(endpoint, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (
                typeof value === "function" &&
                (prop === "chat" || prop === "chatWithFunction" || prop === "zodSchemaResponse")
            ) {
                return async (options: ChatOptionsLike, ...rest: unknown[]) => {
                    const sanitized = options && typeof options === "object"
                        ? await redactor.redactChatOptions(options)
                        : options;
                    return value.call(target, sanitized, ...rest);
                };
            }
            return value;
        },
    });
}
