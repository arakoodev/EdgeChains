import {
  ComprehendClient,
  DetectPiiEntitiesCommand,
  LanguageCode,
  PiiEntity,
} from "@aws-sdk/client-comprehend";

/**
 * The subset of the AWS Comprehend client this module depends on.
 * Anything with a compatible `send` (the real `ComprehendClient`, an
 * aws-sdk-client-mock, or a hand-written fake) can be injected, which is
 * what makes the redactor testable without an AWS account.
 */
export type ComprehendClientLike = Pick<ComprehendClient, "send">;

/** How a detected entity is replaced in the redacted text. */
export type RedactionReplacement = string | ((entity: PiiEntity) => string);

export interface ComprehendRedactorOptions {
  /** AWS region. Defaults to `process.env.AWS_REGION` or "us-east-1". */
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  /** Inject a pre-built (or fake) Comprehend client instead of creating one. */
  client?: ComprehendClientLike;
  /** Language of the text sent to DetectPiiEntities. Defaults to "en". */
  languageCode?: LanguageCode;
  /** Only redact these PII entity types (e.g. ["EMAIL", "SSN"]). Default: all types. */
  entityTypes?: string[];
  /** Minimum confidence score (0-1) an entity needs to be redacted. Default: 0. */
  minScore?: number;
  /**
   * Replacement for every redacted entity: a fixed string, or a function
   * of the entity. Default: asterisks matching the entity length, the
   * style used in the AWS redaction reference architecture.
   */
  replacement?: RedactionReplacement;
}

export interface RedactOptions {
  languageCode?: LanguageCode;
  entityTypes?: string[];
  minScore?: number;
  replacement?: RedactionReplacement;
}

export interface RedactResult {
  /** The original, unmodified text. */
  text: string;
  /** The text with every accepted PII entity replaced. */
  redactedText: string;
  /** The entities that were redacted, with offsets into the original text. */
  entities: PiiEntity[];
}

interface ChatMessageLike {
  content?: string;
  [key: string]: any;
}

interface ChatOptionsLike {
  prompt?: string;
  messages?: ChatMessageLike[];
  [key: string]: any;
}

/** Comprehend's synchronous DetectPiiEntities limit: 5,000 UTF-8 bytes. */
const MAX_TEXT_BYTES = 5000;

const utf8Encoder = new TextEncoder();

function byteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/**
 * Split `text` into chunks of at most `MAX_TEXT_BYTES` UTF-8 bytes each.
 * Breaks prefer the last whitespace inside the window so words (and the
 * entities inside them) are not cut in half; a multi-byte character is
 * never split. Returns each chunk with its character offset in the
 * original text so entity offsets can be remapped to global positions.
 */
function chunkText(text: string): { chunk: string; start: number }[] {
  if (byteLength(text) <= MAX_TEXT_BYTES) {
    return [{ chunk: text, start: 0 }];
  }
  const chunks: { chunk: string; start: number }[] = [];
  let start = 0;
  while (start < text.length) {
    // Longest prefix of text.slice(start) that fits the byte limit.
    let end = start;
    let bytes = 0;
    while (end < text.length) {
      const codePoint = text.codePointAt(end)!;
      const char = String.fromCodePoint(codePoint);
      const charBytes = byteLength(char);
      if (bytes + charBytes > MAX_TEXT_BYTES) break;
      bytes += charBytes;
      end += char.length;
    }
    if (end < text.length) {
      // Prefer breaking on the last whitespace in the second half of
      // the window, so a word is only split when there is no choice.
      const window = text.slice(start, end);
      const lastSpace = Math.max(
        window.lastIndexOf(" "),
        window.lastIndexOf("\n"),
        window.lastIndexOf("\t"),
      );
      if (lastSpace > window.length / 2) {
        end = start + lastSpace + 1;
      }
    }
    chunks.push({ chunk: text.slice(start, end), start });
    start = end;
  }
  return chunks;
}

/**
 * Merge overlapping entities, keeping the longer span (ties: higher
 * score), and return them sorted by begin offset. Comprehend can report
 * nested entities (e.g. a NAME inside an ADDRESS); redacting both would
 * corrupt offsets, so overlaps collapse into a single span.
 */
function mergeOverlapping(entities: PiiEntity[]): PiiEntity[] {
  const sorted = [...entities].sort((a, b) => {
    const byBegin = (a.BeginOffset ?? 0) - (b.BeginOffset ?? 0);
    if (byBegin !== 0) return byBegin;
    return (b.EndOffset ?? 0) - (a.EndOffset ?? 0);
  });
  const merged: PiiEntity[] = [];
  for (const entity of sorted) {
    const last = merged[merged.length - 1];
    if (last && (entity.BeginOffset ?? 0) < (last.EndOffset ?? 0)) {
      const entityLength = (entity.EndOffset ?? 0) - (entity.BeginOffset ?? 0);
      const lastLength = (last.EndOffset ?? 0) - (last.BeginOffset ?? 0);
      if (
        entityLength > lastLength ||
        (entityLength === lastLength && (entity.Score ?? 0) > (last.Score ?? 0))
      ) {
        merged[merged.length - 1] = entity;
      }
      continue;
    }
    merged.push(entity);
  }
  return merged;
}

/**
 * Redacts personally identifiable information (PII) from text using
 * Amazon Comprehend's DetectPiiEntities API.
 *
 * The redactor is built to chain with the SDK's existing endpoint
 * classes (see `redactChatOptions` and `withRedaction`): redact a prompt
 * or a message list first, then hand the result to `OpenAI.chat`,
 * `GeminiAI`, or any other client that accepts `{ prompt, messages }`
 * options.
 */
export class ComprehendRedactor {
  private client: ComprehendClientLike;
  private languageCode: LanguageCode;
  private entityTypes?: string[];
  private minScore: number;
  private replacement?: RedactionReplacement;

  constructor(options: ComprehendRedactorOptions = {}) {
    this.client =
      options.client ||
      new ComprehendClient({
        region: options.region || process.env.AWS_REGION || "us-east-1",
        credentials:
          options.accessKeyId && options.secretAccessKey
            ? {
                accessKeyId: options.accessKeyId,
                secretAccessKey: options.secretAccessKey,
                sessionToken: options.sessionToken,
              }
            : undefined,
      });
    this.languageCode = options.languageCode || LanguageCode.EN;
    this.entityTypes = options.entityTypes;
    this.minScore = options.minScore ?? 0;
    this.replacement = options.replacement;
  }

  /**
   * Detect PII entities in `text`. Texts longer than Comprehend's
   * 5,000-byte synchronous limit are chunked transparently and the
   * returned offsets always refer to the full original text.
   */
  async detectPiiEntities(
    text: string,
    options: RedactOptions = {},
  ): Promise<PiiEntity[]> {
    if (!text) return [];
    const languageCode = options.languageCode || this.languageCode;
    const detected: PiiEntity[] = [];
    for (const { chunk, start } of chunkText(text)) {
      if (!chunk.trim()) continue;
      const response = await this.client.send(
        new DetectPiiEntitiesCommand({
          LanguageCode: languageCode,
          Text: chunk,
        }),
      );
      for (const entity of response.Entities || []) {
        if (
          entity.BeginOffset === undefined ||
          entity.EndOffset === undefined
        ) {
          continue;
        }
        detected.push({
          ...entity,
          BeginOffset: entity.BeginOffset + start,
          EndOffset: entity.EndOffset + start,
        });
      }
    }
    const minScore = options.minScore ?? this.minScore;
    const entityTypes = options.entityTypes || this.entityTypes;
    const filtered = detected.filter((entity) => {
      if ((entity.Score ?? 0) < minScore) return false;
      if (entityTypes && !entityTypes.includes(entity.Type ?? "")) {
        return false;
      }
      return true;
    });
    return mergeOverlapping(filtered);
  }

  /** Detect PII in `text` and replace every accepted entity. */
  async redactText(
    text: string,
    options: RedactOptions = {},
  ): Promise<RedactResult> {
    const entities = await this.detectPiiEntities(text, options);
    const replacement = options.replacement || this.replacement;
    let redactedText = text;
    // Replace from the end of the string backwards so earlier
    // offsets stay valid while the string is being rewritten.
    for (const entity of [...entities].reverse()) {
      const begin = entity.BeginOffset ?? 0;
      const end = entity.EndOffset ?? 0;
      redactedText =
        redactedText.slice(0, begin) +
        this.replacementFor(entity, replacement) +
        redactedText.slice(end);
    }
    return { text, redactedText, entities };
  }

  /** Convenience wrapper: just the redacted string. */
  async redact(text: string, options: RedactOptions = {}): Promise<string> {
    const result = await this.redactText(text, options);
    return result.redactedText;
  }

  /** True when `text` contains at least one accepted PII entity. */
  async containsPii(
    text: string,
    options: RedactOptions = {},
  ): Promise<boolean> {
    const entities = await this.detectPiiEntities(text, options);
    return entities.length > 0;
  }

  /** Redact the `content` of every message in a chat message list. */
  async redactMessages<T extends ChatMessageLike>(
    messages: T[],
    options: RedactOptions = {},
  ): Promise<T[]> {
    const redacted: T[] = [];
    for (const message of messages) {
      if (typeof message.content === "string" && message.content) {
        redacted.push({
          ...message,
          content: await this.redact(message.content, options),
        });
      } else {
        redacted.push(message);
      }
    }
    return redacted;
  }

  /**
   * Redact the `prompt` and `messages` fields of a chat options object,
   * returning a new object. This is the chaining point with the SDK's
   * endpoint classes:
   *
   * ```ts
   * const openai = new OpenAI({ apiKey });
   * const safeOptions = await redactor.redactChatOptions({ prompt: userText });
   * const answer = await openai.chat(safeOptions);
   * ```
   */
  async redactChatOptions<T extends ChatOptionsLike>(
    chatOptions: T,
    options: RedactOptions = {},
  ): Promise<T> {
    const redacted: T = { ...chatOptions };
    if (typeof redacted.prompt === "string" && redacted.prompt) {
      redacted.prompt = await this.redact(redacted.prompt, options);
    }
    if (Array.isArray(redacted.messages)) {
      redacted.messages = await this.redactMessages(redacted.messages, options);
    }
    return redacted;
  }

  /**
   * Wrap an existing endpoint client (e.g. `OpenAI`, `GeminiAI`) so
   * that every method call first redacts the `prompt`/`messages` of its
   * options argument. The wrapped client keeps the original's type and
   * return values; only the outgoing text changes:
   *
   * ```ts
   * const safeOpenAI = redactor.withRedaction(new OpenAI({ apiKey }));
   * await safeOpenAI.chat({ prompt: "My email is a@b.com" }); // sent redacted
   * ```
   */
  withRedaction<T extends object>(client: T): T {
    const redactor = this;
    return new Proxy(client, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return async (...args: any[]) => {
          const [first, ...rest] = args;
          if (
            first &&
            typeof first === "object" &&
            (typeof first.prompt === "string" || Array.isArray(first.messages))
          ) {
            const redactedFirst = await redactor.redactChatOptions(first);
            return value.apply(target, [redactedFirst, ...rest]);
          }
          return value.apply(target, args);
        };
      },
    });
  }

  private replacementFor(
    entity: PiiEntity,
    replacement?: RedactionReplacement,
  ): string {
    if (typeof replacement === "function") return replacement(entity);
    if (typeof replacement === "string") return replacement;
    const length = (entity.EndOffset ?? 0) - (entity.BeginOffset ?? 0);
    return "*".repeat(Math.max(length, 1));
  }
}
