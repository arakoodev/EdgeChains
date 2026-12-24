import {
    DEFAULT_CONFIDENCE_THRESHOLD,
    DEFAULT_LANGUAGE_CODE,
    DEFAULT_MASK_CHAR,
    applyRedactions,
} from "./redactUtils.js";
import type {
    AWSComprehendOptions,
    ComprehendClientLike,
    DetectedPiiEntity,
    ObservableLike,
    ObserverLike,
    RedactionOptions,
    RedactionResult,
    SubscriptionLike,
    TranscriptMessage,
    TranscriptRedactionResult,
} from "./types.js";

type ComprehendSdkModule = {
    ComprehendClient: new (config: Record<string, unknown>) => ComprehendClientLike;
    DetectPiiEntitiesCommand: new (input: { Text: string; LanguageCode: string }) => unknown;
};

export interface ChatEndpointLike<TResult = unknown> {
    chat(options: Record<string, unknown>): Promise<TResult>;
}

function normalizeObserver<T>(observer: ObserverLike<T> | ((value: T) => void)): ObserverLike<T> {
    return typeof observer === "function" ? { next: observer } : observer;
}

export class AWSComprehendPiiRedactor {
    readonly region: string;
    readonly languageCode: string;
    readonly confidenceThreshold: number;
    readonly entityTypes?: AWSComprehendOptions["entityTypes"];
    readonly maskMode: NonNullable<AWSComprehendOptions["maskMode"]>;
    readonly maskChar: string;
    private readonly credentials?: AWSComprehendOptions["credentials"];
    private client?: ComprehendClientLike;
    private commandFactory?: AWSComprehendOptions["commandFactory"];
    private sdkPromise?: Promise<ComprehendSdkModule>;

    constructor(options: AWSComprehendOptions = {}) {
        this.region = options.region || process.env.AWS_REGION || "us-east-1";
        this.languageCode = options.languageCode || DEFAULT_LANGUAGE_CODE;
        this.confidenceThreshold = options.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
        this.entityTypes = options.entityTypes;
        this.maskMode = options.maskMode ?? "placeholder";
        this.maskChar = options.maskChar ?? DEFAULT_MASK_CHAR;
        this.credentials = options.credentials;
        this.client = options.client;
        this.commandFactory = options.commandFactory;
    }

    private async loadSdk(): Promise<ComprehendSdkModule> {
        if (!this.sdkPromise) {
            const moduleName = "@aws-sdk/client-comprehend";
            this.sdkPromise = import(moduleName) as Promise<ComprehendSdkModule>;
        }
        return this.sdkPromise;
    }

    private async getClient(): Promise<ComprehendClientLike> {
        if (this.client) return this.client;
        const { ComprehendClient } = await this.loadSdk();
        const config: Record<string, unknown> = { region: this.region };
        if (this.credentials) {
            config.credentials = this.credentials;
        }
        this.client = new ComprehendClient(config);
        return this.client;
    }

    private async buildCommand(text: string, languageCode: string): Promise<unknown> {
        if (this.commandFactory) {
            return this.commandFactory({ Text: text, LanguageCode: languageCode });
        }
        try {
            const { DetectPiiEntitiesCommand } = await this.loadSdk();
            return new DetectPiiEntitiesCommand({ Text: text, LanguageCode: languageCode });
        } catch (err) {
            if (this.client) {
                return { input: { Text: text, LanguageCode: languageCode } };
            }
            throw err;
        }
    }

    private resolveOptions(overrides: RedactionOptions = {}): Required<Pick<RedactionOptions, "confidenceThreshold" | "maskMode" | "maskChar" | "languageCode">> & {
        entityTypes?: RedactionOptions["entityTypes"];
    } {
        return {
            confidenceThreshold: overrides.confidenceThreshold ?? this.confidenceThreshold,
            entityTypes: overrides.entityTypes ?? this.entityTypes,
            maskMode: overrides.maskMode ?? this.maskMode,
            maskChar: overrides.maskChar ?? this.maskChar,
            languageCode: overrides.languageCode ?? this.languageCode,
        };
    }

    async detectPiiEntities(text: string, languageCode?: string): Promise<DetectedPiiEntity[]> {
        if (!text || !text.trim()) {
            return [];
        }
        const client = await this.getClient();
        const command = await this.buildCommand(text, languageCode ?? this.languageCode);
        const response = await client.send(command);
        return Array.isArray(response?.Entities) ? response.Entities : [];
    }

    async redactText(text: string, overrides?: RedactionOptions): Promise<RedactionResult> {
        const resolved = this.resolveOptions(overrides);
        if (!text || !text.trim()) {
            return {
                originalText: text,
                redactedText: text,
                entities: [],
                appliedEntities: [],
                redactedCount: 0,
            };
        }
        const entities = await this.detectPiiEntities(text, resolved.languageCode);
        const { redactedText, appliedEntities } = applyRedactions(text, entities, resolved);
        return {
            originalText: text,
            redactedText,
            entities,
            appliedEntities,
            redactedCount: appliedEntities.length,
        };
    }

    async redactTranscript(
        messages: TranscriptMessage[],
        overrides?: RedactionOptions
    ): Promise<TranscriptRedactionResult> {
        const results: RedactionResult[] = [];
        const redactedMessages: TranscriptMessage[] = [];
        let totalRedacted = 0;

        for (const msg of messages) {
            const res = await this.redactText(msg.content, overrides);
            results.push(res);
            totalRedacted += res.redactedCount;
            redactedMessages.push({
                ...msg,
                content: res.redactedText,
            });
        }

        return {
            messages,
            redactedMessages,
            results,
            totalRedacted,
        };
    }

    async chain<T>(
        prompt: string,
        next: (redactedPrompt: string, result: RedactionResult) => Promise<T> | T,
        overrides?: RedactionOptions
    ): Promise<T> {
        const result = await this.redactText(prompt, overrides);
        return await next(result.redactedText, result);
    }

    async redactChatOptions(
        chatOptions: Record<string, unknown>,
        overrides?: RedactionOptions
    ): Promise<Record<string, unknown>> {
        const sanitized: Record<string, unknown> = { ...chatOptions };
        if (typeof chatOptions.prompt === "string") {
            const res = await this.redactText(chatOptions.prompt, overrides);
            sanitized.prompt = res.redactedText;
        }
        if (Array.isArray(chatOptions.messages)) {
            const res = await this.redactTranscript(
                chatOptions.messages as TranscriptMessage[],
                overrides
            );
            sanitized.messages = res.redactedMessages;
        }
        return sanitized;
    }

    async chainEndpoint<TResult>(
        endpoint: ChatEndpointLike<TResult>,
        chatOptions: Record<string, unknown>,
        overrides?: RedactionOptions
    ): Promise<TResult> {
        const sanitized = await this.redactChatOptions(chatOptions, overrides);
        return await endpoint.chat(sanitized);
    }

    toObservable(text: string, overrides?: RedactionOptions): ObservableLike<RedactionResult> {
        return {
            subscribe: (observerOrNext): SubscriptionLike => {
                const observer = normalizeObserver(observerOrNext);
                let active = true;
                this.redactText(text, overrides)
                    .then((result) => {
                        if (!active) return;
                        observer.next?.(result);
                        observer.complete?.();
                    })
                    .catch((err) => {
                        if (!active) return;
                        observer.error?.(err);
                    });
                return {
                    unsubscribe: () => {
                        active = false;
                    },
                };
            },
        };
    }

    asOperator(
        overrides?: RedactionOptions
    ): (source$: ObservableLike<string>) => ObservableLike<RedactionResult> {
        return redactPiiOperator(this, overrides);
    }
}

export function redactPiiOperator(
    redactor: AWSComprehendPiiRedactor,
    overrides?: RedactionOptions
): (source$: ObservableLike<string>) => ObservableLike<RedactionResult> {
    return (source$: ObservableLike<string>): ObservableLike<RedactionResult> => ({
        subscribe: (observerOrNext): SubscriptionLike => {
            const observer = normalizeObserver(observerOrNext);
            let pending = 0;
            let sourceCompleted = false;
            let active = true;

            const tryComplete = () => {
                if (active && sourceCompleted && pending === 0) {
                    observer.complete?.();
                }
            };

            const sub = source$.subscribe({
                next: (text) => {
                    pending += 1;
                    redactor
                        .redactText(text, overrides)
                        .then((result) => {
                            if (!active) return;
                            observer.next?.(result);
                        })
                        .catch((err) => {
                            if (!active) return;
                            active = false;
                            sub.unsubscribe();
                            observer.error?.(err);
                        })
                        .finally(() => {
                            pending -= 1;
                            tryComplete();
                        });
                },
                error: (err) => {
                    if (!active) return;
                    active = false;
                    observer.error?.(err);
                },
                complete: () => {
                    sourceCompleted = true;
                    tryComplete();
                },
            });

            return {
                unsubscribe: () => {
                    active = false;
                    sub.unsubscribe();
                },
            };
        },
    });
}

export class RedactionMiddleware {
    private readonly redactor: AWSComprehendPiiRedactor;
    private readonly defaultOverrides?: RedactionOptions;

    constructor(redactor: AWSComprehendPiiRedactor, defaultOverrides?: RedactionOptions) {
        this.redactor = redactor;
        this.defaultOverrides = defaultOverrides;
    }

    wrap<TEndpoint extends ChatEndpointLike<any>>(
        endpoint: TEndpoint,
        overrides?: RedactionOptions
    ): TEndpoint {
        const merged = { ...this.defaultOverrides, ...overrides };
        const redactor = this.redactor;
        return new Proxy(endpoint, {
            get(target, prop, receiver) {
                if (prop === "chat") {
                    return async (chatOptions: Record<string, unknown>) =>
                        redactor.chainEndpoint(target, chatOptions, merged);
                }
                return Reflect.get(target, prop, receiver);
            },
        });
    }
}

export { AWSComprehendPiiRedactor as AWSComprehend };
