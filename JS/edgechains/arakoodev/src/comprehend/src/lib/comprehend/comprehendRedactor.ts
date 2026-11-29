import {
    ComprehendClient,
    DetectPiiEntitiesCommand,
    LanguageCode,
    type ComprehendClientConfig,
    type DetectPiiEntitiesCommandOutput,
    type PiiEntity,
} from "@aws-sdk/client-comprehend";
import {
    applyRedactions,
    type ApplyRedactionsOptions,
    type RedactionResult,
} from "./redact.js";

export interface ComprehendRedactorOptions extends ApplyRedactionsOptions {
    /** AWS region. Defaults to AWS_REGION env var, then "us-east-1". */
    region?: string;
    /** Explicit AWS credentials. Omit to use the default AWS credential chain. */
    credentials?: ComprehendClientConfig["credentials"];
    /**
     * A pre-configured ComprehendClient (or any object with a compatible
     * `send` method). Mainly used for testing and custom transports.
     */
    client?: ComprehendClient;
    /** Language of the input text. DetectPiiEntities currently requires "en". */
    languageCode?: LanguageCode;
}

/** Comprehend DetectPiiEntities accepts at most 5000 UTF-8 bytes per request. */
const MAX_BYTES_PER_REQUEST = 5000;
/** Stay safely below the limit; chunk boundaries prefer whitespace. */
const TARGET_BYTES_PER_CHUNK = 4500;

const textEncoder = new TextEncoder();

function utf8ByteLength(text: string): number {
    return textEncoder.encode(text).length;
}

interface TextChunk {
    text: string;
    /** Character offset of this chunk within the full document. */
    startOffset: number;
}

/**
 * Splits a document into chunks that each fit in one Comprehend request.
 * Splits on the last whitespace before the byte limit when possible so that
 * PII entities are not cut in half.
 */
export function splitIntoChunks(text: string, targetBytes: number = TARGET_BYTES_PER_CHUNK): TextChunk[] {
    if (utf8ByteLength(text) <= targetBytes) {
        return [{ text, startOffset: 0 }];
    }
    const chunks: TextChunk[] = [];
    let start = 0;
    while (start < text.length) {
        // Grow the chunk character by character budget-wise: find the largest
        // end index whose UTF-8 length fits the budget.
        let end = start;
        let bytes = 0;
        while (end < text.length) {
            const ch = text[end];
            const chBytes = utf8ByteLength(ch);
            if (bytes + chBytes > targetBytes && end > start) break;
            bytes += chBytes;
            end++;
        }
        if (end < text.length) {
            // Prefer a whitespace boundary within the last 20% of the chunk.
            const windowStart = start + Math.floor((end - start) * 0.8);
            let boundary = -1;
            for (let i = end - 1; i > windowStart; i--) {
                if (/\s/.test(text[i])) {
                    boundary = i + 1;
                    break;
                }
            }
            if (boundary > start) end = boundary;
        }
        chunks.push({ text: text.slice(start, end), startOffset: start });
        start = end;
    }
    return chunks;
}

/**
 * Utility that redacts personally identifiable information (PII) from text
 * using Amazon Comprehend's DetectPiiEntities API.
 *
 * Example:
 * ```ts
 * const redactor = new ComprehendRedactor({ region: "us-east-1" });
 * const { redactedText } = await redactor.redactText(
 *     "Email me at jane@example.com or call 555-010-1234",
 * );
 * // "Email me at **************** or call ************"
 * ```
 */
export class ComprehendRedactor {
    private readonly client: ComprehendClient;
    private readonly languageCode: LanguageCode;
    private readonly defaults: ApplyRedactionsOptions;

    constructor(options: ComprehendRedactorOptions = {}) {
        this.client =
            options.client ??
            new ComprehendClient({
                region: options.region ?? process.env.AWS_REGION ?? "us-east-1",
                credentials: options.credentials,
            });
        this.languageCode = options.languageCode ?? LanguageCode.EN;
        this.defaults = {
            style: options.style,
            maskChar: options.maskChar,
            typesToRedact: options.typesToRedact,
            minimumConfidence: options.minimumConfidence,
        };
    }

    /**
     * Detects PII entities in the full document. Documents larger than the
     * Comprehend per-request limit are chunked automatically and the returned
     * offsets are rebased onto the full document.
     */
    async detectPiiEntities(text: string): Promise<PiiEntity[]> {
        if (!text) return [];
        const chunks = splitIntoChunks(text);
        const entities: PiiEntity[] = [];
        for (const chunk of chunks) {
            const output: DetectPiiEntitiesCommandOutput = await this.client.send(
                new DetectPiiEntitiesCommand({
                    Text: chunk.text,
                    LanguageCode: this.languageCode,
                }),
            );
            for (const entity of output.Entities ?? []) {
                entities.push({
                    ...entity,
                    BeginOffset:
                        entity.BeginOffset !== undefined ? entity.BeginOffset + chunk.startOffset : undefined,
                    EndOffset: entity.EndOffset !== undefined ? entity.EndOffset + chunk.startOffset : undefined,
                });
            }
        }
        return entities;
    }

    /**
     * Detects PII in `text` and returns the redacted text together with the
     * entities that were redacted. Per-call options override the constructor
     * defaults.
     */
    async redactText(
        text: string,
        options: ApplyRedactionsOptions = {},
    ): Promise<RedactionResult<PiiEntity>> {
        if (!text) return { redactedText: text, entities: [] };
        const entities = await this.detectPiiEntities(text);
        return applyRedactions(text, entities, { ...this.defaults, ...options });
    }

    /** Closes the underlying AWS client. */
    destroy(): void {
        this.client.destroy();
    }
}
