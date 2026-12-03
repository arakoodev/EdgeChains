const { OpenAI } = require("@arakoodev/edgechains.js/ai");
const { ComprehendRedactor } = require("@arakoodev/edgechains.js/comprehend");
import { z } from "zod";

const schema = z.object({
  answer: z.string().describe("The answer to the question"),
});

// This is the chaining pattern the Comprehend module is built for: the
// redactor wraps the existing OpenAI endpoint client, so every prompt is
// stripped of PII by Amazon Comprehend *before* it reaches the LLM. The
// caller keeps using the plain OpenAI API — redaction happens inside
// `withRedaction`.
async function redactedChat({ prompt, openAIApiKey, awsRegion }: any) {
  try {
    const redactor = new ComprehendRedactor({
      region: awsRegion || process.env.AWS_REGION || "us-east-1",
      // AWS credentials are resolved from the standard environment
      // variables (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY) or the
      // shared config/credentials files when not passed explicitly.
    });

    const detection = await redactor.redactText(prompt);
    if (detection.entities.length > 0) {
      console.log(
        `Redacted ${detection.entities.length} PII entit(ies):`,
        detection.entities.map((e: any) => e.Type).join(", "),
      );
      console.log("Redacted prompt:", detection.redactedText);
    }

    const safeOpenAI = redactor.withRedaction(
      new OpenAI({ apiKey: openAIApiKey }),
    );
    let res = await safeOpenAI.zodSchemaResponse({
      prompt,
      schema: schema,
    });
    return JSON.stringify(res);
  } catch (error) {
    return error;
  }
}

module.exports = redactedChat;
