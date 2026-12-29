# redact-pii-chat

Chainable Amazon Comprehend PII redaction for EdgeChains prompt pipelines.

The chain inserts a redaction step in front of the LLM call: raw user input
goes through `ComprehendRedact` (name, email, phone, SSN, credit card, address
and the other Comprehend PII entity types), and only the redacted text flows
into the prompt template and onward to the model — PII never crosses the model
boundary.

## The chain

`jsonnet/main.jsonnet` composes two native steps:

```
user question ──▶ comprehendRedact ──▶ prompt template ──▶ openAICall
```

## SDK usage

```ts
import { ComprehendRedact } from "@arakoodev/edgechains.js/ai";

const redact = new ComprehendRedact({}); // reads AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION

// direct
const { redacted, entities } = await redact.redact("email me at john@example.com");

// piped into the next chain step
const chained = redact.pipe(async (safePrompt) => openai.chat({ prompt: safePrompt }));
const answer = await chained(userText);

// as an observable step
const obs = redact.asObservable();
obs.subscribe((v) => console.log(v.redacted));
await obs.push(userText);

// chat message lists
const safeMessages = await redact.redactMessages(messages);
```

## Run the demo

```bash
npm install
npm run demo
```

With AWS credentials in the environment the redaction runs against real Amazon
Comprehend; without them the chain demonstrates end to end against a local
fallback redactor. Set `OPENAI_API_KEY` to also fire the redacted prompt at a
live model.

## Tests

`src/ai/src/tests/comprehendRedact.test.ts` in the SDK covers entity detection,
back-to-front masking, custom replacements, message-list redaction, pipe
chaining, the observable adapter and out-of-order entity offsets (AWS client
mocked).
