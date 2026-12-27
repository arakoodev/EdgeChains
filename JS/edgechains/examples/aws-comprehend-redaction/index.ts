import {
    ComprehendRedactor,
    withPiiRedaction,
} from "../../arakoodev/src/comprehend/src/lib/comprehendRedactor.ts";
import type { ComprehendClientLike } from "../../arakoodev/src/comprehend/src/lib/comprehendRedactor.ts";

/**
 * Full working example: chaining AWS Comprehend PII redaction with an EdgeChains Endpoint.
 * - When AWS_ACCESS_KEY_ID & AWS_SECRET_ACCESS_KEY are set, calls live AWS Comprehend.
 * - Otherwise runs in deterministic offline demo mode so reviewers can execute immediately.
 */
async function main() {
    const hasAwsCreds = Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);

    const offlineClient: ComprehendClientLike | undefined = hasAwsCreds
        ? undefined
        : {
              async detectPiiEntities({ Text }) {
                  const entities = [];
                  for (const m of Text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
                      entities.push({ Type: "EMAIL", Score: 0.99, BeginOffset: m.index!, EndOffset: m.index! + m[0].length });
                  }
                  for (const m of Text.matchAll(/\b\d{3}-\d{2}-\d{4}\b/g)) {
                      entities.push({ Type: "SSN", Score: 0.96, BeginOffset: m.index!, EndOffset: m.index! + m[0].length });
                  }
                  return { Entities: entities };
              },
          };

    const redactor = new ComprehendRedactor({
        region: process.env.AWS_REGION || "us-east-1",
        minScore: 0.6,
        client: offlineClient,
    });

    const mockEndpoint = {
        async chat(opts: { prompt?: string }) {
            return { content: `[LLM received sanitized prompt]: ${opts.prompt}` };
        },
    };

    const safeEndpoint = withPiiRedaction(mockEndpoint, redactor);
    const rawPrompt = "Please draft a reply to jane.doe@corp.io regarding SSN 123-45-6789.";
    const result = await safeEndpoint.chat({ prompt: rawPrompt });

    console.log("Mode:", hasAwsCreds ? "LIVE AWS Comprehend" : "Offline Demo");
    console.log("Raw prompt:     ", rawPrompt);
    console.log("Endpoint output:", result.content);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
