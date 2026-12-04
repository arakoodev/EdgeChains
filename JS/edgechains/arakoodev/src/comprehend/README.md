# Comprehend — PII redaction for EdgeChains prompts

`@arakoodev/edgechains.js/comprehend` redacts personally identifiable
information from text with Amazon Comprehend's `DetectPiiEntities` API,
so prompts can be sanitized before they reach an LLM endpoint.

## Usage

```ts
import { ComprehendRedactor } from "@arakoodev/edgechains.js/comprehend";

const redactor = new ComprehendRedactor({ region: "us-east-1" });

const { redactedText, entities } = await redactor.redactText(
  "Email John Doe at john.doe@example.com",
);
// redactedText: "Email ******** at ********************"
// entities: [{ Type: "NAME", ... }, { Type: "EMAIL", ... }]
```

Credentials are taken from the constructor options or resolved by the
AWS SDK's default chain (environment variables, shared config files).

## Chaining with endpoint classes

The redactor is designed to compose with the SDK's existing endpoint
classes (`OpenAI`, `GeminiAI`, ...) instead of being called by hand:

```ts
import { OpenAI } from "@arakoodev/edgechains.js/ai";

// Option 1: redact a chat options object, then call the endpoint.
const safeOptions = await redactor.redactChatOptions({ prompt: userText });
await openai.chat(safeOptions);

// Option 2: wrap the client once; every call is redacted transparently.
const safeOpenAI = redactor.withRedaction(new OpenAI({ apiKey }));
await safeOpenAI.chat({ prompt: userText });
```

See `JS/edgechains/examples/redact-pii-before-llm` for a full working
example.

## Behavior notes

- Texts longer than Comprehend's 5,000-byte synchronous limit are
  chunked on UTF-8/whitespace boundaries and entity offsets are remapped
  to the full text.
- Overlapping entities reported by Comprehend are merged into a single
  span so offsets never corrupt the output.
- Filtering is available by entity type and minimum confidence score;
  the replacement can be a fixed string, a per-entity function, or the
  default length-preserving asterisk mask.
- The Comprehend client is injectable (`client` option), which is how
  the unit tests run without an AWS account.
