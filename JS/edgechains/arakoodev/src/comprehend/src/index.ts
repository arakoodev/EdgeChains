export {
    ComprehendRedactor,
    withPiiRedaction,
    splitTextByUtf8Bytes,
    deduplicateSpans,
    buildAwsSigV4Headers,
} from "./lib/comprehendRedactor.js";
export type {
    PiiEntity,
    DetectPiiResponse,
    ComprehendClientLike,
    MaskMode,
    ComprehendRedactorOptions,
    RedactionResult,
    ChatMessageLike,
    ChatOptionsLike,
    ChainableEndpointLike,
    TextChunk,
} from "./lib/comprehendRedactor.js";
