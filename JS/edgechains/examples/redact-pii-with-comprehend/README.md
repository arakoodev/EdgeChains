# Redact PII before calling an LLM endpoint (issue #290)

Wraps any existing EdgeChains JS SDK endpoint (`OpenAI`, `GeminiAI`, `LlamaAI`, or a custom object with `chat`) so every prompt and message content is passed through AWS Comprehend `DetectPiiEntities` before it leaves your process.

```ts
import { OpenAI, ComprehendPIIRedactor, withPiiRedaction } from "@arakoodev/edgechains.js/ai";

const redactor = new ComprehendPIIRedactor({ region: "us-east-1" }); // uses AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
const openai = withPiiRedaction(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), redactor);

const reply = await openai.chat({
    prompt: "Summarise this ticket: customer jane@example.com called from 555-0100",
});
// Comprehend detects EMAIL + PHONE; OpenAI only receives:
// "Summarise this ticket: customer [REDACTED] called from [REDACTED]"
```

Options: `minScore` (default 0.5), `entityTypes` (Comprehend PII type allowlist), `replacement` (default `[REDACTED]`), `languageCode` (default `en`), `client` (inject a mock or custom Comprehend client), `endpoint` (override host for local tests).

`streamedChat` is wrapped the same way. Chain another redactor with `wrapped.withRedaction(anotherRedactor)`.

## Run the offline demo

`npm install && npm start` runs `src/index.ts` with an in-memory mock Comprehend client and a stub endpoint, so no AWS or OpenAI credentials are needed:

```
[redacted prompt] Summarise this ticket: customer [REDACTED] called from [REDACTED]
[endpoint received] Summarise this ticket: customer [REDACTED] called from [REDACTED]
[redactions] EMAIL 0.99, PHONE 0.95
```
