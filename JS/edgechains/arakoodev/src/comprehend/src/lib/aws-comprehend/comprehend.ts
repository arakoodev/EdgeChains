import {
  ComprehendClient,
  DetectPiiEntitiesCommand,
  type ComprehendClientConfig,
  type LanguageCode,
  type PiiEntity,
  type PiiEntityType,
} from "@aws-sdk/client-comprehend";

/** Max size of a DetectPiiEntities request (100 KB of UTF-8). */
const COMPREHEND_MAX_BYTES = 100_000;

export interface PiiMatch {
  type: PiiEntityType | string;
  score: number;
  /** offsets in code points (the unit Comprehend uses) */
  beginOffset: number;
  endOffset: number;
  text: string;
}

export interface RedactionResult {
  redactedText: string;
  entities: PiiMatch[];
}

export interface ComprehendRedactorOptions {
  /** AWS region. Falls back to AWS_REGION / AWS_DEFAULT_REGION. */
  region?: string;
  /** Explicit credentials. Without them the default AWS credential chain is used. */
  credentials?: ComprehendClientConfig["credentials"];
  /** Custom endpoint (e.g. a VPC endpoint or a local mock). */
  endpoint?: string;
  /** Use an existing client instead of creating one. */
  client?: Pick<ComprehendClient, "send">;
  /** Language of the text. Defaults to "en". */
  languageCode?: LanguageCode | string;
  /** Only redact these entity types (e.g. ["EMAIL", "PHONE"]). Defaults to all types. */
  entityTypes?: Array<PiiEntityType | string>;
  /** Minimum confidence score for an entity to be redacted. Defaults to 0.5. */
  minScore?: number;
  /**
   * "entityType" replaces an entity with `[TYPE]` (e.g. `[EMAIL]`),
   * "mask" replaces every character with `maskCharacter`.
   * Defaults to "entityType".
   */
  mode?: "entityType" | "mask";
  /** Character used by the "mask" mode. Defaults to "*". */
  maskCharacter?: string;
  /** Max UTF-8 bytes per request, mainly for testing. Defaults to 100 KB. */
  maxBytesPerRequest?: number;
}

/**
 * Detects and redacts PII (names, emails, phone numbers, credit cards, SSNs, ...)
 * with Amazon Comprehend's DetectPiiEntities API.
 *
 * ```ts
 * const redactor = new ComprehendRedactor({ region: "us-east-1" });
 * const { redactedText } = await redactor.redact("Hi, I am John, john@doe.com");
 * // "Hi, I am [NAME], [EMAIL]"
 * ```
 */
export class ComprehendRedactor {
  readonly client: Pick<ComprehendClient, "send">;
  readonly languageCode: string;
  readonly entityTypes?: Set<string>;
  readonly minScore: number;
  readonly mode: "entityType" | "mask";
  readonly maskCharacter: string;
  readonly maxBytesPerRequest: number;

  constructor(options: ComprehendRedactorOptions = {}) {
    this.client =
      options.client ??
      new ComprehendClient({
        region:
          options.region ||
          process.env.AWS_REGION ||
          process.env.AWS_DEFAULT_REGION,
        credentials: options.credentials,
        endpoint: options.endpoint,
      });
    this.languageCode = options.languageCode || "en";
    this.entityTypes = options.entityTypes
      ? new Set(options.entityTypes)
      : undefined;
    this.minScore = options.minScore ?? 0.5;
    this.mode = options.mode || "entityType";
    this.maskCharacter = options.maskCharacter || "*";
    this.maxBytesPerRequest =
      options.maxBytesPerRequest || COMPREHEND_MAX_BYTES;

    if ([...this.maskCharacter].length !== 1) {
      throw new Error("maskCharacter must be a single character");
    }
  }

  /**
   * Returns the PII entities found in `text` (filtered by `entityTypes` and `minScore`),
   * sorted by position. Long texts are split into several requests.
   */
  async detect(text: string): Promise<PiiMatch[]> {
    if (!text) return [];

    const codePoints = Array.from(text);
    const matches: PiiMatch[] = [];

    for (const chunk of splitIntoChunks(codePoints, this.maxBytesPerRequest)) {
      const chunkText = codePoints.slice(chunk.start, chunk.end).join("");
      const response = await this.client.send(
        new DetectPiiEntitiesCommand({
          Text: chunkText,
          LanguageCode: this.languageCode as LanguageCode,
        }),
      );

      for (const entity of (response as { Entities?: PiiEntity[] }).Entities ??
        []) {
        if (
          entity.BeginOffset === undefined ||
          entity.EndOffset === undefined ||
          entity.Type === undefined
        ) {
          continue;
        }
        const score = entity.Score ?? 0;
        if (score < this.minScore) continue;
        if (this.entityTypes && !this.entityTypes.has(entity.Type)) continue;

        const beginOffset = chunk.start + entity.BeginOffset;
        const endOffset = chunk.start + entity.EndOffset;
        matches.push({
          type: entity.Type,
          score,
          beginOffset,
          endOffset,
          text: codePoints.slice(beginOffset, endOffset).join(""),
        });
      }
    }

    return matches.sort((a, b) => a.beginOffset - b.beginOffset);
  }

  /** Detects PII in `text` and returns the redacted text plus the entities that were redacted. */
  async redact(text: string): Promise<RedactionResult> {
    const entities = await this.detect(text);
    return { redactedText: this.applyRedactions(text, entities), entities };
  }

  /** Convenience method that only returns the redacted text. */
  async redactText(text: string): Promise<string> {
    return (await this.redact(text)).redactedText;
  }

  /** Returns true if `text` contains PII (after filtering). */
  async containsPii(text: string): Promise<boolean> {
    return (await this.detect(text)).length > 0;
  }

  /** Replaces the given entities in `text` (offsets in code points). */
  applyRedactions(text: string, entities: PiiMatch[]): string {
    const codePoints = Array.from(text);
    let result = "";
    let cursor = 0;

    for (const entity of [...entities].sort(
      (a, b) => a.beginOffset - b.beginOffset,
    )) {
      // overlapping entities are merged into the previous replacement
      if (entity.endOffset <= cursor) continue;
      const begin = Math.max(entity.beginOffset, cursor);
      result += codePoints.slice(cursor, begin).join("");
      result +=
        this.mode === "mask"
          ? this.maskCharacter.repeat(entity.endOffset - begin)
          : `[${entity.type}]`;
      cursor = entity.endOffset;
    }

    return result + codePoints.slice(cursor).join("");
  }
}

const utf8Length = (codePoint: string) => Buffer.byteLength(codePoint, "utf8");

/**
 * Splits text (as code points) into chunks of at most `maxBytes` UTF-8 bytes,
 * preferring to cut at whitespace so entities are not split in half.
 */
export function splitIntoChunks(
  codePoints: string[],
  maxBytes: number,
): Array<{ start: number; end: number }> {
  const chunks: Array<{ start: number; end: number }> = [];
  let start = 0;

  while (start < codePoints.length) {
    let bytes = 0;
    let end = start;
    let lastWhitespace = -1;

    while (end < codePoints.length) {
      const size = utf8Length(codePoints[end]);
      if (bytes + size > maxBytes) break;
      bytes += size;
      if (/\s/.test(codePoints[end])) lastWhitespace = end;
      end++;
    }

    if (end < codePoints.length && lastWhitespace > start) {
      end = lastWhitespace + 1;
    }
    if (end === start) {
      // a single code point is larger than maxBytes; can't happen with maxBytes >= 4
      end = start + 1;
    }

    chunks.push({ start, end });
    start = end;
  }

  return chunks;
}
