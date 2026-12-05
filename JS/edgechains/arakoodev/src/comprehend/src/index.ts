export {
  ComprehendRedactor,
  splitIntoChunks,
  type ComprehendRedactorOptions,
  type PiiMatch,
  type RedactionResult,
} from "./lib/aws-comprehend/comprehend.js";
export {
  withPiiRedaction,
  type WithPiiRedactionOptions,
} from "./lib/aws-comprehend/withPiiRedaction.js";
