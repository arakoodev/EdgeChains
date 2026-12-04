/**
 * Offline demo for the ComprehendRedactor (issue #290).
 *
 * Runs the REAL module from the built package with a fake Comprehend
 * client injected — the exact same pattern the unit tests use — so it
 * needs no AWS account, no credentials and no network. The fake client
 * "detects" a fixed set of literal PII strings and reports their
 * offsets, exactly like DetectPiiEntities would.
 *
 * Run from JS/edgechains/arakoodev after `npm install`:
 *   node ../examples/redact-pii-before-llm/demo-offline.cjs
 */
"use strict";

const {
  ComprehendRedactor,
} = require("../../arakoodev/dist/comprehend/src/index.js");

const KNOWN_PII = [
  { value: "John Doe", type: "NAME", score: 0.98 },
  { value: "john.doe@example.com", type: "EMAIL", score: 0.99 },
  { value: "123-45-6789", type: "SSN", score: 0.97 },
  { value: "4111-1111-1111-1111", type: "CREDIT_DEBIT_NUMBER", score: 0.96 },
];

function createFakeClient() {
  return {
    send: async (command) => {
      const text = command.input.Text;
      const entities = [];
      for (const pii of KNOWN_PII) {
        let index = text.indexOf(pii.value);
        while (index !== -1) {
          entities.push({
            Type: pii.type,
            Score: pii.score,
            BeginOffset: index,
            EndOffset: index + pii.value.length,
          });
          index = text.indexOf(pii.value, index + 1);
        }
      }
      return { Entities: entities };
    },
  };
}

const line = "=".repeat(72);

async function main() {
  const redactor = new ComprehendRedactor({ client: createFakeClient() });

  const prompt =
    "Draft a reply to John Doe (john.doe@example.com, SSN 123-45-6789) " +
    "about the charge on his card 4111-1111-1111-1111.";

  console.log(line);
  console.log("STEP 1 — The prompt the user wrote (contains PII):");
  console.log(line);
  console.log(prompt);

  const result = await redactor.redactText(prompt);

  console.log();
  console.log(line);
  console.log("STEP 2 — PII entities detected:");
  console.log(line);
  for (const e of result.entities) {
    console.log(
      `  ${e.Type.padEnd(20)} "${prompt.slice(e.BeginOffset, e.EndOffset)}"  (score ${e.Score})`,
    );
  }

  console.log();
  console.log(line);
  console.log("STEP 3 — The prompt AFTER redaction (default mask):");
  console.log(line);
  console.log(result.redactedText);

  // Endpoint chaining: wrap a fake LLM client; it prints what it receives.
  const fakeLlmClient = {
    async createChatCompletion(options) {
      console.log();
      console.log(line);
      console.log("STEP 4 — What the LLM endpoint actually received:");
      console.log(line);
      console.log(options.prompt);
      return { answer: "(demo — no real LLM is called)" };
    },
  };

  const safeClient = redactor.withRedaction(fakeLlmClient);
  await safeClient.createChatCompletion({ prompt });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
