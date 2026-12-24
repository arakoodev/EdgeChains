# AWS Comprehend PII Redaction Example

Demonstrates chaining `AWSComprehendPiiRedactor` with EdgeChains AI endpoints and observable streams to redact PII before prompts leave your environment.

## Run locally (no AWS credentials required)

Uses Node.js 22+ built-in TypeScript stripping with a mocked Comprehend client and mocked chat endpoint:

```bash
node demo.mjs
```

## Real AWS usage

Install `@aws-sdk/client-comprehend` (listed in `@arakoodev/edgechains.js` dependencies), configure `AWS_REGION` and AWS credentials, and omit the `client` option:

```ts
import { AWSComprehendPiiRedactor, OpenAI, RedactionMiddleware } from "@arakoodev/edgechains.js/ai";

const redactor = new AWSComprehendPiiRedactor({
    region: "us-east-1",
    confidenceThreshold: 0.7,
    maskMode: "placeholder",
});

const openai = new RedactionMiddleware(redactor).wrap(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }));
const reply = await openai.chat({ prompt: "Email Jane at jane@example.com about invoice 42." });
```
