import { ComprehendRedactor } from "@arakoodev/edgechains.js/comprehend";

/**
 * Uses the default AWS credential chain (env vars, ~/.aws/credentials, IAM role).
 * AWS_REGION selects the region; AWS_COMPREHEND_ENDPOINT can point to a custom endpoint.
 */
export const redactor = new ComprehendRedactor({
    region: process.env.AWS_REGION || "us-east-1",
    endpoint: process.env.AWS_COMPREHEND_ENDPOINT || undefined,
    minScore: 0.5,
});
