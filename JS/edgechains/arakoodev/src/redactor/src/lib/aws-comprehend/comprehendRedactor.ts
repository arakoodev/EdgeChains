import {
    ComprehendClient,
    DetectPiiEntitiesCommand,
    LanguageCode,
} from "@aws-sdk/client-comprehend";

/**
 * A single PII entity detected by AWS Comprehend. Offsets are character
 * (Unicode code point) offsets into the original text.
 */
export interface PiiEntity {
    type: string;
    beginOffset: number;
    endOffset: number;
    score: number;
}

export interface DetectPiiArgs {
    client: ComprehendClient;
    text: string;
    languageCode?: string;
}

export interface RedactPiiArgs {
    client: ComprehendClient;
    text: string;
    languageCode?: string;
    /** Replacement text used for every redacted span. Defaults to "[REDACTED]". */
    mask?: string;
    /** When true, each span is replaced with "[<TYPE>]" (e.g. "[EMAIL]") instead of `mask`. */
    maskByType?: boolean;
    /** Only redact entities whose confidence score is at least this value (0-1). Defaults to 0. */
    minScore?: number;
    /** When provided, only redact entities of these types (e.g. ["EMAIL", "PHONE"]). */
    entityTypes?: string[];
}

export interface RedactPiiResult {
    redactedText: string;
    entities: PiiEntity[];
}

// AWS Comprehend synchronous APIs accept at most 5,000 bytes of UTF-8 text per document.
const MAX_DOCUMENT_BYTES = 5000;

function utf8ByteLength(codePoint: number): number {
    if (codePoint < 0x80) return 1;
    if (codePoint < 0x800) return 2;
    if (codePoint < 0x10000) return 3;
    return 4;
}

/**
 * Split text into chunks of at most `maxBytes` UTF-8 bytes so each chunk can
 * be sent to the Comprehend synchronous API. Breaks prefer whitespace so a
 * PII entity is not split across chunks. Offsets are code point offsets into
 * the original text.
 */
function splitIntoChunks(text: string, maxBytes: number): { chunk: string; offset: number }[] {
    const chars = Array.from(text);
    const chunks: { chunk: string; offset: number }[] = [];
    let start = 0;
    while (start < chars.length) {
        let end = start;
        let bytes = 0;
        while (end < chars.length) {
            const charBytes = utf8ByteLength(chars[end].codePointAt(0)!);
            if (bytes + charBytes > maxBytes) break;
            bytes += charBytes;
            end++;
        }
        if (end < chars.length) {
            // Prefer breaking after whitespace so an entity is not split.
            for (let i = end - 1; i > start; i--) {
                if (/\s/.test(chars[i])) {
                    end = i + 1;
                    break;
                }
            }
        }
        chunks.push({ chunk: chars.slice(start, end).join(""), offset: start });
        start = end;
    }
    return chunks;
}

/**
 * Replace every entity span in `text` with the mask produced by `maskFor`.
 * Overlapping entities (which Comprehend does not normally return) are
 * de-duplicated by keeping the earliest one.
 */
function applyRedaction(
    text: string,
    entities: PiiEntity[],
    maskFor: (entity: PiiEntity) => string
): string {
    const chars = Array.from(text);
    const sorted = [...entities].sort((a, b) => a.beginOffset - b.beginOffset);
    const nonOverlapping: PiiEntity[] = [];
    let lastEnd = -1;
    for (const entity of sorted) {
        if (entity.beginOffset >= lastEnd) {
            nonOverlapping.push(entity);
            lastEnd = entity.endOffset;
        }
    }
    // Replace from the end backwards so earlier offsets stay valid.
    for (let i = nonOverlapping.length - 1; i >= 0; i--) {
        const entity = nonOverlapping[i];
        chars.splice(entity.beginOffset, entity.endOffset - entity.beginOffset, maskFor(entity));
    }
    return chars.join("");
}

export class ComprehendRedactor {
    AWS_REGION: string;
    AWS_ACCESS_KEY_ID?: string;
    AWS_SECRET_ACCESS_KEY?: string;
    AWS_SESSION_TOKEN?: string;

    constructor(
        AWS_REGION?: string,
        AWS_ACCESS_KEY_ID?: string,
        AWS_SECRET_ACCESS_KEY?: string,
        AWS_SESSION_TOKEN?: string
    ) {
        this.AWS_REGION = AWS_REGION || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION!;
        this.AWS_ACCESS_KEY_ID = AWS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID;
        this.AWS_SECRET_ACCESS_KEY = AWS_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY;
        this.AWS_SESSION_TOKEN = AWS_SESSION_TOKEN || process.env.AWS_SESSION_TOKEN;
    }

    // Function to create an AWS Comprehend client. When no explicit
    // credentials are configured, the SDK default credential chain
    // (environment variables, shared config, IAM role) is used.
    createClient() {
        const credentials =
            this.AWS_ACCESS_KEY_ID && this.AWS_SECRET_ACCESS_KEY
                ? {
                      accessKeyId: this.AWS_ACCESS_KEY_ID,
                      secretAccessKey: this.AWS_SECRET_ACCESS_KEY,
                      sessionToken: this.AWS_SESSION_TOKEN,
                  }
                : undefined;
        return new ComprehendClient({ region: this.AWS_REGION, credentials });
    }

    /**
     * Detect PII entities in text using AWS Comprehend.
     * Text longer than the 5,000-byte synchronous API limit is split into
     * chunks and the returned offsets are adjusted to the original text.
     * @param client The AWS Comprehend client instance.
     * @param text The text to scan for PII.
     * @param languageCode The language of the text (e.g. "en"). Defaults to "en".
     * @returns The detected PII entities with offsets into the original text.
     * @throws Error if detection fails.
     */
    async detectPii({ client, text, languageCode = "en" }: DetectPiiArgs): Promise<PiiEntity[]> {
        try {
            if (!text) {
                return [];
            }
            const entities: PiiEntity[] = [];
            for (const { chunk, offset } of splitIntoChunks(text, MAX_DOCUMENT_BYTES)) {
                const response = await client.send(
                    new DetectPiiEntitiesCommand({
                        Text: chunk,
                        LanguageCode: languageCode as LanguageCode,
                    })
                );
                for (const entity of response.Entities ?? []) {
                    entities.push({
                        type: entity.Type ?? "UNKNOWN",
                        beginOffset: (entity.BeginOffset ?? 0) + offset,
                        endOffset: (entity.EndOffset ?? 0) + offset,
                        score: entity.Score ?? 0,
                    });
                }
            }
            return entities;
        } catch (error) {
            console.error("Error detecting PII with AWS Comprehend:", error);
            throw error;
        }
    }

    /**
     * Redact PII from text using AWS Comprehend: detects PII entities and
     * replaces each one with a mask.
     * @param client The AWS Comprehend client instance.
     * @param text The text to redact.
     * @param languageCode The language of the text (e.g. "en"). Defaults to "en".
     * @param mask Replacement text for every redacted span. Defaults to "[REDACTED]".
     * @param maskByType When true, spans are replaced with "[<TYPE>]" instead of `mask`.
     * @param minScore Only redact entities with a confidence score >= this value.
     * @param entityTypes When provided, only redact entities of these types.
     * @returns The redacted text and the entities that were redacted.
     * @throws Error if detection fails.
     */
    async redactPii({
        client,
        text,
        languageCode = "en",
        mask = "[REDACTED]",
        maskByType = false,
        minScore = 0,
        entityTypes,
    }: RedactPiiArgs): Promise<RedactPiiResult> {
        try {
            const detected = await this.detectPii({ client, text, languageCode });
            const entities = detected.filter(
                (entity) =>
                    entity.score >= minScore && (!entityTypes || entityTypes.includes(entity.type))
            );
            const redactedText = applyRedaction(text, entities, (entity) =>
                maskByType ? `[${entity.type}]` : mask
            );
            return { redactedText, entities };
        } catch (error) {
            console.error("Error redacting PII with AWS Comprehend:", error);
            throw error;
        }
    }
}
