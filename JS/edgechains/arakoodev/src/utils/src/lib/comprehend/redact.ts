/**
 * PII redaction utility backed by Amazon Comprehend.
 *
 * `ComprehendRedactor` calls Comprehend's DetectPiiEntities API to find
 * personally identifiable information in a piece of text and replaces each
 * detected span with a mask (by default `[TYPE]`, e.g. `[EMAIL]`).
 *
 * The Comprehend client is injected, so the redaction logic can be unit
 * tested with a fake client and no AWS account. Use
 * `createComprehendRedactor()` for the real AWS SDK v3 client.
 */

export interface PiiEntity {
    /** Entity type as reported by Comprehend, e.g. "EMAIL", "PHONE", "SSN". */
    Type?: string;
    /** Inclusive character offset where the entity starts. */
    BeginOffset?: number;
    /** Exclusive character offset where the entity ends. */
    EndOffset?: number;
    /** Detection confidence between 0 and 1. */
    Score?: number;
}

/** The slice of the Comprehend client this utility depends on. */
export interface ComprehendPiiClient {
    detectPiiEntities(params: {
        Text: string;
        LanguageCode: string;
    }): Promise<{ Entities?: PiiEntity[] }>;
}

export interface RedactOptions {
    /** Language code passed to Comprehend. Defaults to "en". */
    languageCode?: string;
    /** Only redact entities at or above this confidence. Defaults to 0 (all). */
    minScore?: number;
    /** Only redact these entity types (e.g. ["EMAIL", "SSN"]). Default: all types. */
    types?: string[];
    /**
     * Build the replacement for one entity. Defaults to `[TYPE]`
     * (or `*` repeated to the entity length when `maskWithAsterisks` is set).
     */
    replacement?: (entity: PiiEntity, originalText: string) => string;
    /** Replace each entity with `*` repeated to its length, instead of `[TYPE]`. */
    maskWithAsterisks?: boolean;
}

const defaultReplacement = (entity: PiiEntity): string =>
    `[${entity.Type ?? "PII"}]`;

function replacementFor(
    entity: PiiEntity,
    original: string,
    options: RedactOptions,
): string {
    if (options.replacement) return options.replacement(entity, original);
    if (options.maskWithAsterisks) return "*".repeat(original.length);
    return defaultReplacement(entity);
}

function isUsableEntity(
    entity: PiiEntity,
    textLength: number,
    options: RedactOptions,
): boolean {
    if (
        typeof entity.BeginOffset !== "number" ||
        typeof entity.EndOffset !== "number" ||
        entity.BeginOffset < 0 ||
        entity.EndOffset > textLength ||
        entity.BeginOffset >= entity.EndOffset
    ) {
        return false;
    }
    if (options.minScore !== undefined && (entity.Score ?? 0) < options.minScore) {
        return false;
    }
    if (options.types && entity.Type && !options.types.includes(entity.Type)) {
        return false;
    }
    return true;
}

/**
 * Replace the given PII entity spans in `text`. Pure function — exported so
 * callers with entities from any source (not just Comprehend) can reuse it.
 * Overlapping entities are resolved in favour of the earliest, longest span.
 */
export function redactEntities(
    text: string,
    entities: PiiEntity[],
    options: RedactOptions = {},
): string {
    const usable = entities
        .filter((e) => isUsableEntity(e, text.length, options))
        .sort(
            (a, b) =>
                (a.BeginOffset ?? 0) - (b.BeginOffset ?? 0) ||
                (b.EndOffset ?? 0) - (a.EndOffset ?? 0),
        );

    let out = "";
    let cursor = 0;
    for (const entity of usable) {
        const begin = entity.BeginOffset as number;
        const end = entity.EndOffset as number;
        if (begin < cursor) continue; // overlaps an already-redacted span
        out += text.slice(cursor, begin);
        out += replacementFor(entity, text.slice(begin, end), options);
        cursor = end;
    }
    out += text.slice(cursor);
    return out;
}

export class ComprehendRedactor {
    constructor(private readonly client: ComprehendPiiClient) {}

    /** Detect the PII entities in `text` without modifying it. */
    async detectPii(
        text: string,
        options: RedactOptions = {},
    ): Promise<PiiEntity[]> {
        const { Entities } = await this.client.detectPiiEntities({
            Text: text,
            LanguageCode: options.languageCode ?? "en",
        });
        return Entities ?? [];
    }

    /** Detect PII in `text` and return the text with every entity masked. */
    async redactText(text: string, options: RedactOptions = {}): Promise<string> {
        if (!text) return text;
        const entities = await this.detectPii(text, options);
        return redactEntities(text, entities, options);
    }
}

/**
 * Build a redactor using the real Amazon Comprehend client from AWS SDK v3.
 * `@aws-sdk/client-comprehend` is loaded dynamically so this module stays
 * usable (and testable) without the SDK installed; add it to your project
 * dependencies to use this factory.
 */
export async function createComprehendRedactor(
    region?: string,
): Promise<ComprehendRedactor> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let sdk: any;
    try {
        // Variable specifier keeps bundlers/tsc from requiring the package.
        const specifier = "@aws-sdk/client-comprehend";
        sdk = await import(/* webpackIgnore: true */ specifier);
    } catch {
        throw new Error(
            "createComprehendRedactor requires the '@aws-sdk/client-comprehend' " +
                "package. Install it, or construct ComprehendRedactor with your own client.",
        );
    }
    const client = new sdk.ComprehendClient(region ? { region } : {});
    const adapter: ComprehendPiiClient = {
        async detectPiiEntities(params) {
            const out = await client.send(
                new sdk.DetectPiiEntitiesCommand(params),
            );
            return { Entities: out.Entities };
        },
    };
    return new ComprehendRedactor(adapter);
}
