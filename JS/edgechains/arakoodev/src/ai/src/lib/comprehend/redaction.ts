export interface PiiEntity {
    Score: number;
    Type: string;
    BeginOffset: number;
    EndOffset: number;
}

export interface RedactionOptions {
    /** Minimum Comprehend confidence to redact (0-1). Default 0.5. */
    minScore?: number;
    /** Optional allowlist of Comprehend PII entity types to redact. */
    entityTypes?: string[];
    /** Replacement text for each redacted span. Default "[REDACTED]". */
    replacement?: string;
}

export interface RedactionRecord {
    type: string;
    beginOffset: number;
    endOffset: number;
    score: number;
}

export interface RedactionResult {
    text: string;
    entities: PiiEntity[];
    redactions: RedactionRecord[];
}

const DEFAULT_MIN_SCORE = 0.5;
const DEFAULT_REPLACEMENT = "[REDACTED]";

/**
 * Apply AWS Comprehend PII entity spans to text.
 * Pure function: no network, no mutation of the input array, safe on overlapping or
 * out-of-range offsets. Spans are applied left-to-right; an overlapping lower-score
 * span is skipped rather than corrupting offsets.
 */
export function applyRedactions(
    text: string,
    entities: PiiEntity[],
    options: RedactionOptions = {}
): RedactionResult {
    const minScore = options.minScore ?? DEFAULT_MIN_SCORE;
    const replacement = options.replacement ?? DEFAULT_REPLACEMENT;
    const allowedTypes = options.entityTypes && options.entityTypes.length > 0 ? new Set(options.entityTypes) : null;

    const accepted = (entities || [])
        .filter((e) => e && typeof e.BeginOffset === "number" && typeof e.EndOffset === "number")
        .filter((e) => (e.Score ?? 1) >= minScore)
        .filter((e) => !allowedTypes || allowedTypes.has(e.Type))
        .map((e) => ({
            ...e,
            BeginOffset: Math.max(0, Math.min(text.length, e.BeginOffset)),
            EndOffset: Math.max(0, Math.min(text.length, e.EndOffset)),
        }))
        .filter((e) => e.EndOffset > e.BeginOffset)
        .sort((a, b) => a.BeginOffset - b.BeginOffset || b.EndOffset - a.EndOffset || (b.Score ?? 0) - (a.Score ?? 0));

    let cursor = 0;
    let out = "";
    const applied: PiiEntity[] = [];
    const redactions: RedactionRecord[] = [];

    for (const entity of accepted) {
        if (entity.BeginOffset < cursor) continue;
        out += text.slice(cursor, entity.BeginOffset);
        out += replacement;
        cursor = entity.EndOffset;
        applied.push(entity);
        redactions.push({
            type: entity.Type,
            beginOffset: entity.BeginOffset,
            endOffset: entity.EndOffset,
            score: entity.Score,
        });
    }
    out += text.slice(cursor);
    return { text: out, entities: applied, redactions };
}
