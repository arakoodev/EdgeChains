import type { DetectedPiiEntity, RedactionOptions } from "./types.js";

export const DEFAULT_CONFIDENCE_THRESHOLD = 0.5;
export const DEFAULT_LANGUAGE_CODE = "en";
export const DEFAULT_MASK_CHAR = "*";

export function filterEntities(
    entities: DetectedPiiEntity[] | undefined,
    textLength: number,
    options: RedactionOptions = {}
): DetectedPiiEntity[] {
    if (!Array.isArray(entities) || entities.length === 0 || textLength <= 0) {
        return [];
    }
    const threshold = options.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
    const allowSet =
        options.entityTypes && options.entityTypes.length > 0 && !options.entityTypes.includes("ALL")
            ? new Set(options.entityTypes)
            : null;

    return entities
        .filter((entity) => {
            const score = entity.Score ?? 0;
            if (score < threshold) return false;
            if (allowSet && (!entity.Type || !allowSet.has(entity.Type))) return false;
            const start = entity.BeginOffset;
            const end = entity.EndOffset;
            if (typeof start !== "number" || typeof end !== "number") return false;
            if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
            return end > start && start < textLength && end > 0;
        })
        .map((entity) => ({
            ...entity,
            BeginOffset: Math.max(0, Math.floor(entity.BeginOffset as number)),
            EndOffset: Math.min(textLength, Math.floor(entity.EndOffset as number)),
        }))
        .filter((entity) => (entity.EndOffset as number) > (entity.BeginOffset as number));
}

export function mergeOverlappingEntities(entities: DetectedPiiEntity[]): DetectedPiiEntity[] {
    if (entities.length <= 1) {
        return [...entities];
    }

    const sorted = [...entities].sort((a, b) => {
        const startDiff = (a.BeginOffset ?? 0) - (b.BeginOffset ?? 0);
        if (startDiff !== 0) return startDiff;
        const scoreDiff = (b.Score ?? 0) - (a.Score ?? 0);
        if (scoreDiff !== 0) return scoreDiff;
        return (b.EndOffset ?? 0) - (a.EndOffset ?? 0);
    });

    const merged: DetectedPiiEntity[] = [];
    for (const current of sorted) {
        const prev = merged[merged.length - 1];
        if (!prev || (current.BeginOffset ?? 0) >= (prev.EndOffset ?? 0)) {
            merged.push({ ...current });
            continue;
        }
        const currentEnd = current.EndOffset ?? 0;
        const prevEnd = prev.EndOffset ?? 0;
        const currentScore = current.Score ?? 0;
        const prevScore = prev.Score ?? 0;

        if (currentEnd > prevEnd) {
            prev.EndOffset = currentEnd;
        }
        if (currentScore > prevScore && current.Type) {
            prev.Type = current.Type;
            prev.Score = currentScore;
        }
    }
    return merged;
}

export function formatReplacement(
    entity: DetectedPiiEntity,
    originalSlice: string,
    options: RedactionOptions = {}
): string {
    const mode = options.maskMode ?? "placeholder";
    if (typeof mode === "function") {
        return mode(entity, originalSlice);
    }
    if (mode === "mask") {
        const maskChar = options.maskChar ?? DEFAULT_MASK_CHAR;
        return maskChar.repeat(Math.max(1, originalSlice.length));
    }
    return `[${entity.Type ?? "PII"}]`;
}

export function applyRedactions(
    text: string,
    entities: DetectedPiiEntity[] | undefined,
    options: RedactionOptions = {}
): { redactedText: string; appliedEntities: DetectedPiiEntity[] } {
    if (!text) {
        return { redactedText: text, appliedEntities: [] };
    }
    const filtered = filterEntities(entities, text.length, options);
    if (filtered.length === 0) {
        return { redactedText: text, appliedEntities: [] };
    }
    const merged = mergeOverlappingEntities(filtered);
    let result = text;
    // Apply from right to left so earlier offsets remain valid
    for (let i = merged.length - 1; i >= 0; i--) {
        const entity = merged[i];
        const start = entity.BeginOffset as number;
        const end = entity.EndOffset as number;
        const slice = result.slice(start, end);
        const replacement = formatReplacement(entity, slice, options);
        result = result.slice(0, start) + replacement + result.slice(end);
    }
    return { redactedText: result, appliedEntities: merged };
}
