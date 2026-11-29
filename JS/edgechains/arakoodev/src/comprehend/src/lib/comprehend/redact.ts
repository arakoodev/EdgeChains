/**
 * Pure redaction logic for Amazon Comprehend entity results.
 *
 * This module has no AWS dependency: it takes the entity spans reported by
 * Comprehend (DetectPiiEntities / DetectEntities) and produces redacted text.
 * Keeping it pure makes the redaction behaviour unit-testable without an
 * AWS account or network access.
 */

export interface ComprehendEntityLike {
    /** Entity type as reported by Comprehend, e.g. "EMAIL", "SSN", "NAME". */
    Type?: string;
    /** Confidence score between 0 and 1. */
    Score?: number;
    /** Inclusive character offset (UTF-16 code units, as JS strings index). */
    BeginOffset?: number;
    /** Exclusive character offset. */
    EndOffset?: number;
}

export type RedactionStyle = "mask" | "label";

export interface ApplyRedactionsOptions {
    /**
     * "mask" replaces every character of the span with `maskChar`
     * (preserving the original length), "label" replaces the span with
     * `[TYPE]`, e.g. `[EMAIL]`.
     */
    style?: RedactionStyle;
    /** Character used when style is "mask". Defaults to "*". */
    maskChar?: string;
    /** Only redact entities whose Type is in this list (case-insensitive). */
    typesToRedact?: string[];
    /** Only redact entities with Score >= this value. Defaults to 0. */
    minimumConfidence?: number;
}

export interface RedactionResult<T extends ComprehendEntityLike = ComprehendEntityLike> {
    redactedText: string;
    /** The entities that were actually redacted, in document order. */
    entities: T[];
}

const DEFAULT_MASK_CHAR = "*";

/**
 * Normalises, filters, de-overlaps and sorts entity spans.
 * Overlapping spans are merged into their union so the output is never
 * corrupted by double replacement.
 */
export function selectEntitiesToRedact<T extends ComprehendEntityLike>(
    text: string,
    entities: readonly T[],
    options: ApplyRedactionsOptions = {},
): T[] {
    const minimumConfidence = options.minimumConfidence ?? 0;
    const typeFilter = options.typesToRedact
        ? new Set(options.typesToRedact.map((t) => t.toUpperCase()))
        : undefined;

    const candidates = entities
        .filter(
            (e) =>
                typeof e.BeginOffset === "number" &&
                typeof e.EndOffset === "number" &&
                (e.BeginOffset as number) >= 0 &&
                (e.EndOffset as number) > (e.BeginOffset as number) &&
                (e.EndOffset as number) <= text.length &&
                (e.Score === undefined || e.Score >= minimumConfidence) &&
                (!typeFilter || (e.Type !== undefined && typeFilter.has(e.Type.toUpperCase()))),
        )
        .sort((a, b) => (a.BeginOffset as number) - (b.BeginOffset as number) || (b.EndOffset as number) - (a.EndOffset as number));

    const merged: T[] = [];
    for (const entity of candidates) {
        const last = merged[merged.length - 1];
        if (last && (entity.BeginOffset as number) < (last.EndOffset as number)) {
            // Overlapping or nested span: extend the previous span, keeping
            // the higher-scored entity's metadata.
            if ((entity.EndOffset as number) > (last.EndOffset as number)) {
                const winner = (entity.Score ?? 0) > (last.Score ?? 0) ? entity : last;
                merged[merged.length - 1] = {
                    ...winner,
                    BeginOffset: last.BeginOffset,
                    EndOffset: entity.EndOffset,
                };
            }
            continue;
        }
        merged.push(entity);
    }
    return merged;
}

/**
 * Applies redactions to `text` using the given entity spans.
 * Spans are replaced from the end of the document towards the beginning so
 * that earlier offsets stay valid while replacing.
 */
export function applyRedactions<T extends ComprehendEntityLike>(
    text: string,
    entities: readonly T[],
    options: ApplyRedactionsOptions = {},
): RedactionResult<T> {
    const style: RedactionStyle = options.style ?? "mask";
    const maskChar = options.maskChar ?? DEFAULT_MASK_CHAR;
    const selected = selectEntitiesToRedact(text, entities, options);

    let redactedText = text;
    for (let i = selected.length - 1; i >= 0; i--) {
        const entity = selected[i];
        const begin = entity.BeginOffset as number;
        const end = entity.EndOffset as number;
        const replacement =
            style === "label" ? `[${(entity.Type ?? "REDACTED").toUpperCase()}]` : maskChar.repeat(end - begin);
        redactedText = redactedText.slice(0, begin) + replacement + redactedText.slice(end);
    }

    return { redactedText, entities: selected };
}
