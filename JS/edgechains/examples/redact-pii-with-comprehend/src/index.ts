import { AwsComprehend, OpenAI } from "@arakoodev/edgechains.js/ai";

/**
 * Example: redact PII from a prompt with Amazon Comprehend before it is
 * sent to an LLM endpoint.
 *
 * Two modes:
 *
 * 1. Real services (default). Required environment variables:
 *      AWS_REGION            e.g. "us-east-1"
 *      AWS_ACCESS_KEY_ID     AWS credentials with comprehend:DetectPiiEntities
 *      AWS_SECRET_ACCESS_KEY
 *      OPENAI_API_KEY        used for the chat call after redaction
 *
 * 2. Mock mode (MOCK_COMPREHEND=1): no credentials needed. A small fake
 *    Comprehend client is injected into AwsComprehend and the redactor is
 *    chained with a stub endpoint that echoes what it received, so the
 *    whole example runs end to end offline. The fake enforces the real
 *    5,000-byte DetectPiiEntities limit, which is what makes the long
 *    document in step 2 interesting: it only succeeds because
 *    AwsComprehend splits the text into byte-safe chunks and maps the
 *    detected offsets back to the full document.
 *
 * Run with: npm start            (real services)
 *           MOCK_COMPREHEND=1 npm start   (mock mode)
 */

const MOCK = process.env.MOCK_COMPREHEND === "1";

/**
 * Minimal stand-in for Amazon Comprehend used in mock mode. Detects a
 * name, an email address and a card number with regular expressions and,
 * like the real service, rejects any request text over 5,000 UTF-8 bytes.
 */
class FakeComprehendClient {
  async send(command: any) {
    const text: string = command.input.Text;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > 5000) {
      throw new Error(
        `TextSizeLimitExceededException: Input text size exceeds limit. ` +
          `MaxBytes [5000], ActualBytes [${bytes}]`,
      );
    }
    const patterns: Array<[RegExp, string]> = [
      [/\bJohn Doe\b/g, "NAME"],
      [/[\w.]+@[\w.]+\.\w+/g, "EMAIL"],
      [/\b\d{4} \d{4} \d{4} \d{4}\b/g, "CREDIT_DEBIT_NUMBER"],
    ];
    const entities = [];
    for (const [pattern, type] of patterns) {
      for (const match of text.matchAll(pattern)) {
        entities.push({
          Type: type,
          Score: 0.99,
          BeginOffset: match.index,
          EndOffset: match.index + match[0].length,
        });
      }
    }
    return { Entities: entities };
  }
}

/** Stub endpoint for mock mode: reports the prompt it was given. */
class EchoEndpoint {
  async chat(options: any) {
    return { content: `endpoint received prompt: "${options.prompt}"` };
  }
}

function buildComprehend() {
  if (MOCK) {
    // Inject the fake client; AwsComprehend never talks to AWS.
    return new AwsComprehend({ client: new FakeComprehendClient() as any });
  }
  return new AwsComprehend({
    region: process.env.AWS_REGION || "us-east-1",
  });
}

async function main() {
  const comprehend = buildComprehend();

  // 1. Detect and redact a short prompt.
  const prompt =
    "Hi, I am John Doe. Please email the invoice to john@example.com " +
    "and charge my card 4111 1111 1111 1111 if the order ships late.";

  const { redactedText, entities } = await comprehend.redactPii(prompt);
  console.log("Original prompt: ", prompt);
  console.log(
    "Detected PII:    ",
    entities.map((e) => `${e.Type} (${e.Score?.toFixed(2)})`).join(", "),
  );
  console.log("Redacted prompt: ", redactedText);
  console.log();

  // 2. Redact a document that exceeds Comprehend's 5,000-byte limit.
  //    The filler contains multi-byte characters (each 🚀 is 4 UTF-8
  //    bytes); AwsComprehend chunks the text without splitting any
  //    character and returns offsets that index into the full document.
  const longDocument =
    "Quarterly field notes 🚀 ".repeat(300) +
    "Final note: the customer asked us to bill jane@example.com instead.";
  const long = await comprehend.redactPii(longDocument);
  console.log(
    `Long document:    ${Buffer.byteLength(longDocument, "utf8")} UTF-8 bytes ` +
      `(limit per request: 5000)`,
  );
  console.log(
    "Detected PII:    ",
    long.entities
      .map(
        (e) =>
          `${e.Type} at [${e.BeginOffset}, ${e.EndOffset}) = ` +
          `"${longDocument.slice(e.BeginOffset, e.EndOffset)}"`,
      )
      .join(", "),
  );
  console.log("Redacted ending: ", "..." + long.redactedText.slice(-80));
  console.log();

  // 3. Chain the redactor with an endpoint: the endpoint only ever
  //    receives the redacted prompt.
  const endpoint = MOCK
    ? new EchoEndpoint()
    : new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const redactedEndpoint = comprehend.chain(endpoint as any);

  const response = await redactedEndpoint.chat({ prompt });
  console.log("Model response:  ", response.content);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
