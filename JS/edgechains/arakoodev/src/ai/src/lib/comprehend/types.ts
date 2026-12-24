export type ComprehendPiiEntityType =
    | "BANK_ACCOUNT_NUMBER"
    | "BANK_ROUTING"
    | "CREDIT_DEBIT_NUMBER"
    | "CREDIT_DEBIT_CVV"
    | "CREDIT_DEBIT_EXPIRY"
    | "PIN"
    | "EMAIL"
    | "ADDRESS"
    | "NAME"
    | "PHONE"
    | "SSN"
    | "DATE_TIME"
    | "PASSPORT_NUMBER"
    | "DRIVER_ID"
    | "URL"
    | "AGE"
    | "USERNAME"
    | "PASSWORD"
    | "AWS_ACCESS_KEY"
    | "AWS_SECRET_KEY"
    | "IP_ADDRESS"
    | "MAC_ADDRESS"
    | "ALL"
    | (string & {});

export interface DetectedPiiEntity {
    Type?: ComprehendPiiEntityType;
    Score?: number;
    BeginOffset?: number;
    EndOffset?: number;
}

export interface DetectPiiEntitiesResponse {
    Entities?: DetectedPiiEntity[];
}

export interface ComprehendClientLike {
    send(command: unknown): Promise<DetectPiiEntitiesResponse>;
}

export interface TranscriptMessage {
    role: string;
    content: string;
    name?: string;
}

export type MaskFormatter = (entity: DetectedPiiEntity, originalText: string) => string;

export type RedactionMaskMode = "placeholder" | "mask" | MaskFormatter;

export interface RedactionOptions {
    confidenceThreshold?: number;
    entityTypes?: ComprehendPiiEntityType[];
    maskMode?: RedactionMaskMode;
    maskChar?: string;
    languageCode?: string;
}

export interface AWSComprehendOptions extends RedactionOptions {
    region?: string;
    credentials?: {
        accessKeyId: string;
        secretAccessKey: string;
        sessionToken?: string;
    };
    client?: ComprehendClientLike;
    commandFactory?: (input: { Text: string; LanguageCode: string }) => unknown;
}

export interface RedactionResult {
    originalText: string;
    redactedText: string;
    entities: DetectedPiiEntity[];
    appliedEntities: DetectedPiiEntity[];
    redactedCount: number;
}

export interface TranscriptRedactionResult {
    messages: TranscriptMessage[];
    redactedMessages: TranscriptMessage[];
    results: RedactionResult[];
    totalRedacted: number;
}

export interface ObserverLike<T> {
    next?: (value: T) => void;
    error?: (err: unknown) => void;
    complete?: () => void;
}

export interface SubscriptionLike {
    unsubscribe(): void;
}

export interface ObservableLike<T> {
    subscribe(observer: ObserverLike<T> | ((value: T) => void)): SubscriptionLike;
}
