/**
 * Working example for the AWS Comprehend PII redactor (issue #290).
 *
 * Demonstrates chaining ComprehendRedactor with an existing prompt flow:
 *   1. detect + redact PII from a user prompt,
 *   2. (send the redacted prompt to your LLM of choice),
 *   3. restore the original PII values in the model response.
 *
 * Run with real AWS credentials:
 *   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... AWS_REGION=us-east-1 \
 *     npx ts-node src/ai/src/examples/comprehend-redactor-example.ts
 *
 * The redaction logic is unit-tested in src/ai/src/tests/comprehend.test.ts and
 * runs without network access there via a mocked axios client.
 */
import { ComprehendRedactor } from "../lib/comprehend/comprehend.js";

async function main() {
    const redactor = new ComprehendRedactor({
        // Credentials fall back to AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION.
        region: process.env.AWS_REGION || "us-east-1",
    });

    const userPrompt =
        "Hi, my name is Jane Doe. Email jane.doe@example.com or call 415-555-0199.";

    // 1. Redact PII before it ever leaves our network.
    const { redactedText, entities } = await redactor.redact(userPrompt);
    console.log("Redacted prompt ->", redactedText);
    console.log("Entities map   ->", entities);

    // 2. `redactedText` is now safe to send to OpenAI / Gemini / Llama / etc.
    //    const llmResponse = await openAI.chat({ prompt: redactedText });

    // 3. Restore original values in the model's response.
    const fakeModelResponse = `Thanks ${entities["[NAME_1]"] ?? "there"}, we will reply to ${redactedText.match(/\[EMAIL_1\]/)?.[0] ?? "you"}.`;
    const restored = redactor.restore(fakeModelResponse, entities);
    console.log("Restored response ->", restored);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});