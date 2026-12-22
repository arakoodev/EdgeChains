import { DetectPiiEntitiesCommand, type PiiEntity } from "@aws-sdk/client-comprehend";
import { Observable, concatMap, defer, from, map, toArray, type OperatorFunction } from "rxjs";

export interface PiiDetector {
    send(
        command: DetectPiiEntitiesCommand,
        options: { abortSignal: AbortSignal }
    ): Promise<{ Entities?: PiiEntity[] }>;
}

export interface ChatInput {
    prompt?: string;
    messages?: ReadonlyArray<{ content: string }>;
}

// Snapshot on arrival so a reused input cannot rewrite queued requests.
function snapshot<T extends ChatInput>(input: T): T {
    const copy = { ...input };
    if (copy.messages !== undefined) {
        if (!Array.isArray(copy.messages)) throw new TypeError("Expected a message array");
        copy.messages = Array.from(copy.messages, (message) => ({ ...message }));
    }
    return copy;
}

// Comprehend offsets refer to characters. JS slice on the original string
// would count the two UTF-16 code units in an astral character separately.
function mask(text: string, entities: PiiEntity[] | undefined): string {
    if (!Array.isArray(entities)) throw new Error("Missing Comprehend entities");
    const chars = Array.from(text);
    const ranges = entities.map(({ BeginOffset: start, EndOffset: end }) => {
        if (
            start === undefined ||
            end === undefined ||
            !Number.isInteger(start) ||
            !Number.isInteger(end) ||
            start < 0 ||
            start >= end ||
            end > chars.length
        )
            throw new Error("Invalid Comprehend span");
        return { start, end };
    });
    ranges.sort((a, b) => a.start - b.start);

    let cursor = 0;
    const pieces: string[] = [];
    for (const { start, end } of ranges) {
        // Overlapping or nested matches must not expose any part of the union.
        if (start >= cursor) pieces.push(chars.slice(cursor, start).join(""), "[REDACTED]");
        cursor = Math.max(cursor, end);
    }
    return pieces.join("") + chars.slice(cursor).join("");
}

/** Sends raw text to Amazon Comprehend. No LLM is contacted by this class. */
export class ComprehendRedactor {
    constructor(
        private readonly client: PiiDetector,
        private readonly language: "en" | "es" = "en"
    ) {}

    redact(text: string): Observable<string> {
        return new Observable<string>((subscriber) => {
            if (typeof text !== "string") throw new TypeError("Expected plain text");
            if (!text) {
                subscriber.next("");
                subscriber.complete();
                return;
            }
            // Reject whole inputs instead of cutting through a potential entity.
            if (new TextEncoder().encode(text).length > 100_000) {
                throw new RangeError("Text exceeds 100,000 UTF-8 bytes");
            }
            const controller = new AbortController();
            const command = new DetectPiiEntitiesCommand({
                Text: text,
                LanguageCode: this.language,
            });
            let settled = false;
            const fail = () => {
                settled = true;
                // Provider errors can include the unredacted request.
                if (!subscriber.closed)
                    subscriber.error(new Error("Comprehend PII detection failed"));
            };
            try {
                this.client.send(command, { abortSignal: controller.signal }).then((result) => {
                    settled = true;
                    if (subscriber.closed) return;
                    try {
                        subscriber.next(mask(text, result.Entities));
                        subscriber.complete();
                    } catch {
                        fail();
                    }
                }, fail);
            } catch {
                fail();
            }
            return () => {
                if (!settled) controller.abort();
            };
        });
    }

    /** Copy all text fields before the first asynchronous call. Emit once, only on success. */
    redactChat<T extends ChatInput>(input: T): Observable<T> {
        return defer(() => {
            const copy = snapshot(input);
            const fields: string[] = [];
            if (copy.prompt !== undefined) fields.push(copy.prompt);
            copy.messages?.forEach((message) => fields.push(message.content));
            if (!fields.length || fields.some((field) => typeof field !== "string")) {
                throw new TypeError("Expected a text prompt or text messages");
            }
            return from(fields).pipe(
                concatMap((field) => this.redact(field)),
                toArray(),
                map((values) => {
                    let i = 0;
                    if (copy.prompt !== undefined) copy.prompt = values[i++];
                    copy.messages?.forEach((message) => {
                        message.content = values[i++];
                    });
                    return copy;
                })
            );
        });
    }
}

/** Bind the SDK method once, e.g. new RedactingEndpoint(redactor, ai.chat.bind(ai)). */
export class RedactingEndpoint<T extends ChatInput, R> {
    constructor(
        private readonly redactor: ComprehendRedactor,
        private readonly invoke: (input: T) => PromiseLike<R> | Observable<R>
    ) {}

    call(input: T): Observable<R> {
        return this.redactor.redactChat(input).pipe(concatMap((safe) => this.invoke(safe)));
    }

    operator(): OperatorFunction<T, R> {
        return (source) =>
            source.pipe(
                map((input) => snapshot(input)),
                concatMap((input) => this.call(input))
            );
    }
}
