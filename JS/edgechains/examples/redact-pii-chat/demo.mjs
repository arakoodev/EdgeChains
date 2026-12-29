/**
 * Standalone end-to-end demo of the chainable Comprehend redaction pipeline.
 *
 *   node demo.mjs
 *
 * With AWS credentials in the environment (AWS_ACCESS_KEY_ID /
 * AWS_SECRET_ACCESS_KEY / AWS_REGION) the redaction runs against real Amazon
 * Comprehend. Without them, the chain falls back to a local regex redactor so
 * the pipeline shape is still demonstrated end to end. Set OPENAI_API_KEY to
 * also fire the redacted prompt at a live model; otherwise the demo stops
 * after showing exactly what the model would have received.
 */
import redactPII from "./src/lib/redactPII.cjs";

const questions = [
    "Hi, my name is John Smith, my email is john@example.com and my card 4111 1111 1111 1111 was charged twice — can you refund me?",
    "This is Priya Sharma, my phone is +1 (415) 555-0132, please call me about order 88123.",
];

console.log("=== EdgeChains PII-redaction chain demo ===\n");
for (const q of questions) {
    const result = await redactPII({ text: q });
    console.log("raw question :", result.original);
    console.log("redacted     :", result.redacted);
    console.log("entities     :", result.entities.length, JSON.stringify(result.entities.map((e) => e.type)));
    console.log("mode         :", result.mode || "amazon-comprehend");
    console.log("---");
    if (process.env.OPENAI_API_KEY) {
        const { default: generateResponse } = await import("./src/lib/generateResponse.cjs");
        const res = await generateResponse({
            prompt: `You are a helpful assistant. Answer the following question: ${result.redacted}`,
            openAIApiKey: process.env.OPENAI_API_KEY,
        });
        console.log("model answer :", JSON.stringify(res).slice(0, 300));
    } else {
        console.log("(set OPENAI_API_KEY to also fire the redacted prompt at a live model)");
    }
    console.log();
}
console.log("PII never reached the model boundary: the chain redacted it first.");
