import {
  ComprehendClient,
  DetectPiiEntitiesCommand,
  type LanguageCode,
  type PiiEntity,
  type PiiEntityType,
} from "@aws-sdk/client-comprehend";
import { ComprehendRedactedEndpoint } from "./redactedEndpoint.js";

/**
 * Maximum size of a single `DetectPiiEntities` request, in UTF-8 bytes.
 * The synchronous Comprehend APIs reject larger texts, so longer input
 * is split into chunks of at most this size (see `splitIntoChunks`).
 */
export const MAX_DETECT_PII_TEXT_BYTES = 5000;

/** UTF-8 byte length of a single Unicode code point. */
function utf8ByteLength(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

function isWhitespace(codePoint: number): boolean {
  return (
    codePoint === 0x20 || // space
    codePoint === 0x09 || // tab
    codePoint === 0x0a || // line feed
    codePoint === 0x0d || // carriage return
    codePoint === 0x0b || // vertical tab
    codePoint === 0x0c || // form feed
    codePoint === 0xa0 // no-break space
  );
}

interface TextChunk {
  text: string;
  /** Index of the chunk's first character within the full text. */
  startOffset: number;
}

interface AwsComprehendConstructionOptions {
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  /**
   * Provide a pre-built Comprehend client (useful for tests or when the
   * caller manages the AWS SDK lifecycle itself). When omitted, a client
   * is created from the region/credential options above.
   */
  client?: ComprehendClient;
}

interface DetectPiiOptions {
  languageCode?: LanguageCode;
}

type PiiMaskStyle = "label" | "character" | "fixed";

interface RedactPiiOptions extends DetectPiiOptions {
  /**
   * How detected entities are replaced in the text:
   * - "label" (default): the span becomes `[ENTITY_TYPE]`, e.g. `[EMAIL]`
   * - "character": the span becomes `maskChar` repeated to the span length
   * - "fixed": the span becomes the fixed `replacement` string
   */
  maskStyle?: PiiMaskStyle;
  maskChar?: string;
  replacement?: string;
  /** Only redact these entity types; everything else is left untouched. */
  entityTypes?: PiiEntityType[];
  /** Only redact entities detected with at least this confidence (0-1). */
  minScore?: number;
}

interface RedactPiiReturnOptions {
  redactedText: string;
  entities: PiiEntity[];
}

interface messageOption {
  role: string;
  content: string;
  name?: string;
}

export type { PiiEntity, PiiEntityType };

/**
 * Utility class that uses Amazon Comprehend to detect personally
 * identifiable information (PII) in prompts and redact it before the
 * prompt is sent to an LLM endpoint.
 *
 * Redaction follows the pattern from the AWS machine-learning blog
 * ("Detecting and redacting PII using Amazon Comprehend"): entities are
 * located with `DetectPiiEntities` and the matching spans of the original
 * text are then replaced locally, so the sensitive values never leave
 * this process.
 *
 * Texts larger than Comprehend's 5,000-byte synchronous limit are split
 * into byte-safe chunks (preferring whitespace boundaries, never cutting
 * a multi-byte UTF-8 character) and the detected entity offsets are
 * mapped back to positions in the full text, so callers always see
 * offsets that index into the string they passed in.
 */
export class AwsComprehend {
  client: ComprehendClient;
  region: string;

  constructor(options: AwsComprehendConstructionOptions = {}) {
    this.region =
      options.region ||
      process.env.AWS_REGION ||
      process.env.AWS_DEFAULT_REGION ||
      "";
    if (options.client) {
      this.client = options.client;
    } else {
      this.checkConfig();
      this.client = new ComprehendClient({
        region: this.region || undefined,
        credentials:
          options.accessKeyId && options.secretAccessKey
            ? {
                accessKeyId: options.accessKeyId,
                secretAccessKey: options.secretAccessKey,
                sessionToken: options.sessionToken,
              }
            : undefined,
      });
    }
  }

  private checkConfig(): void {
    if (!this.region) {
      console.warn(
        "AWS region is missing. Please provide a region or add it in .env file as AWS_REGION",
      );
    }
  }

  async detectPiiEntities(
    text: string,
    detectOptions: DetectPiiOptions = {},
  ): Promise<PiiEntity[]> {
    const entities: PiiEntity[] = [];
    for (const chunk of this.splitIntoChunks(text)) {
      const response = await this.client.send(
        new DetectPiiEntitiesCommand({
          Text: chunk.text,
          LanguageCode: detectOptions.languageCode || "en",
        }),
      );
      for (const entity of response.Entities || []) {
        if (
          chunk.startOffset === 0 ||
          entity.BeginOffset === undefined ||
          entity.EndOffset === undefined
        ) {
          entities.push(entity);
        } else {
          // Remap the chunk-local offsets to the full text.
          entities.push({
            ...entity,
            BeginOffset: entity.BeginOffset + chunk.startOffset,
            EndOffset: entity.EndOffset + chunk.startOffset,
          });
        }
      }
    }
    return entities;
  }

  /**
   * Split a text into chunks of at most MAX_DETECT_PII_TEXT_BYTES UTF-8
   * bytes each. The chunks partition the text exactly (their concatenation
   * is the original string); boundaries prefer the last whitespace seen
   * inside the current chunk and never fall inside a multi-byte UTF-8
   * character, so no character is ever corrupted by a split.
   */
  private splitIntoChunks(text: string): TextChunk[] {
    if (text.length === 0) {
      return [{ text, startOffset: 0 }];
    }
    const chunks: TextChunk[] = [];
    let start = 0;
    while (start < text.length) {
      const end = this.chunkEndIndex(text, start);
      chunks.push({ text: text.slice(start, end), startOffset: start });
      start = end;
    }
    return chunks;
  }

  /**
   * Index just past the longest prefix of `text.slice(start)` that fits
   * within the byte limit, backing off to the last whitespace boundary
   * inside that prefix when there is one. Always advances by at least
   * one full character.
   */
  private chunkEndIndex(text: string, start: number): number {
    let bytes = 0;
    let end = start;
    let lastBreak = -1;
    while (end < text.length) {
      const codePoint = text.codePointAt(end) as number;
      const charBytes = utf8ByteLength(codePoint);
      if (bytes + charBytes > MAX_DETECT_PII_TEXT_BYTES) {
        break;
      }
      bytes += charBytes;
      end += codePoint > 0xffff ? 2 : 1;
      if (isWhitespace(codePoint)) {
        lastBreak = end;
      }
    }
    if (end >= text.length) {
      return text.length;
    }
    if (lastBreak > start) {
      return lastBreak;
    }
    if (end > start) {
      return end;
    }
    // Defensive: a single character always fits the limit, so this is
    // unreachable, but never return `start` itself (that would loop).
    const first = text.codePointAt(start) as number;
    return start + (first > 0xffff ? 2 : 1);
  }

  /**
   * Merge entities whose spans overlap into a single span covering their
   * union. Comprehend can report overlapping entities (e.g. an ADDRESS
   * containing a NAME); replacing overlapping spans one by one would
   * corrupt the text, because each replacement shifts the offsets of the
   * spans that follow it. The merged span keeps the type and score of
   * its highest-confidence constituent.
   */
  private mergeOverlappingEntities(entities: PiiEntity[]): PiiEntity[] {
    const sorted = [...entities].sort(
      (a, b) =>
        (a.BeginOffset || 0) - (b.BeginOffset || 0) ||
        (b.EndOffset || 0) - (a.EndOffset || 0),
    );
    const merged: PiiEntity[] = [];
    for (const entity of sorted) {
      const last = merged[merged.length - 1];
      if (last && (entity.BeginOffset || 0) < (last.EndOffset || 0)) {
        if ((entity.EndOffset || 0) > (last.EndOffset || 0)) {
          last.EndOffset = entity.EndOffset;
        }
        if ((entity.Score || 0) > (last.Score || 0)) {
          last.Type = entity.Type;
          last.Score = entity.Score;
        }
      } else {
        merged.push({ ...entity });
      }
    }
    return merged;
  }

  async redactPii(
    text: string,
    redactOptions: RedactPiiOptions = {},
  ): Promise<RedactPiiReturnOptions> {
    const detected = await this.detectPiiEntities(text, redactOptions);
    const filtered = detected.filter((entity) => {
      if (
        redactOptions.entityTypes &&
        entity.Type &&
        !redactOptions.entityTypes.includes(entity.Type)
      ) {
        return false;
      }
      if (
        redactOptions.minScore &&
        (entity.Score || 0) < redactOptions.minScore
      ) {
        return false;
      }
      return entity.BeginOffset !== undefined && entity.EndOffset !== undefined;
    });

    // Merge overlapping spans first: replacing them one by one would
    // corrupt the output, as each edit invalidates the next span's
    // offsets. The merged spans are disjoint, so replacing them from
    // the end of the text backwards keeps every remaining offset valid.
    const entities = this.mergeOverlappingEntities(filtered);
    const sorted = [...entities].sort(
      (a, b) => (b.BeginOffset || 0) - (a.BeginOffset || 0),
    );
    let redactedText = text;
    for (const entity of sorted) {
      const mask = this.maskFor(entity, redactOptions);
      redactedText =
        redactedText.slice(0, entity.BeginOffset) +
        mask +
        redactedText.slice(entity.EndOffset);
    }
    return { redactedText, entities };
  }

  private maskFor(entity: PiiEntity, redactOptions: RedactPiiOptions): string {
    const style = redactOptions.maskStyle || "label";
    if (style === "character") {
      const length = (entity.EndOffset || 0) - (entity.BeginOffset || 0);
      return (redactOptions.maskChar || "*").repeat(length);
    }
    if (style === "fixed") {
      return redactOptions.replacement || "[REDACTED]";
    }
    return `[${entity.Type || "PII"}]`;
  }

  async redactMessages(
    messages: messageOption[],
    redactOptions: RedactPiiOptions = {},
  ): Promise<messageOption[]> {
    const redactedMessages: messageOption[] = [];
    for (const message of messages) {
      const { redactedText } = await this.redactPii(
        message.content,
        redactOptions,
      );
      redactedMessages.push({ ...message, content: redactedText });
    }
    return redactedMessages;
  }

  /**
   * Chain this redactor with an existing Endpoint class (OpenAI,
   * GeminiAI, LlamaAI, ...). Returns an endpoint with the same `chat`
   * method whose prompt/messages are redacted before they reach the
   * wrapped endpoint.
   */
  chain<T extends { chat: (options: any) => Promise<any> }>(
    endpoint: T,
  ): ComprehendRedactedEndpoint<T> {
    return new ComprehendRedactedEndpoint(endpoint, this);
  }
}
