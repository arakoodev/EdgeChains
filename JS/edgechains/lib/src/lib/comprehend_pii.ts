import { Observable, from, map } from 'rxjs';

export interface PiiEntity {
  Score?: number;
  Type?: string;
  BeginOffset?: number;
  EndOffset?: number;
}

export interface ComprehendDetectPiiResponse {
  Entities?: PiiEntity[];
}

export interface PiiRedactorOptions {
  confidenceThreshold?: number;
  placeholderFormat?: (type: string) => string;
  supportedTypes?: string[];
}

export class ComprehendPiiRedactor {
  private threshold: number;
  private formatPlaceholder: (type: string) => string;
  private types?: Set<string>;

  constructor(options?: PiiRedactorOptions) {
    this.threshold = options?.confidenceThreshold ?? 0.8;
    this.formatPlaceholder = options?.placeholderFormat ?? ((type) => `[REDACTED_${type}]`);
    this.types = options?.supportedTypes ? new Set(options.supportedTypes) : undefined;
  }

  public redactText(text: string, entities: PiiEntity[] = []):
    string {
    const filtered = entities
      .filter((e) => (e.Score ?? 1) >= this.threshold)
      .filter((e) => !this.types || (e.Type && this.types.has(e.Type)))
      .filter((e) => typeof e.BeginOffset === 'number' && typeof e.EndOffset === 'number' && e.BeginOffset < e.EndOffset);

    // Sort descending by BeginOffset so indices do not shift during splice replacement
    const sorted = filtered.sort((a, b) => (b.BeginOffset ?? 0) - (a.BeginOffset ?? 0));

    let result = text;
    for (const entity of sorted) {
      const start = entity.BeginOffset!;
      const end = entity.EndOffset!;
      if (start >= 0 && end <= result.length) {
        const type = entity.Type ?? 'PII';
        const placeholder = this.formatPlaceholder(type);
        result = result.slice(0, start) + placeholder + result.slice(end);
      }
    }
    return result;
  }
}
