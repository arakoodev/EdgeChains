# Redact PII with Amazon Comprehend

This example chains a PII-redaction step (Amazon Comprehend `DetectPiiEntities`) in front of the OpenAI endpoint, so names, emails, phone numbers, credit cards, SSNs, ... in a prompt are replaced (e.g. `[NAME]`, `[EMAIL]`) **before** the prompt leaves your server.

```ts
import { OpenAI } from "@arakoodev/edgechains.js/ai";
import { ComprehendRedactor, withPiiRedaction } from "@arakoodev/edgechains.js/comprehend";

const openai = withPiiRedaction(new OpenAI({ apiKey }), new ComprehendRedactor({ region: "us-east-1" }));
await openai.chat({ prompt: "Write a reply to John Doe (john@doe.com)" });
// OpenAI receives: "Write a reply to [NAME] ([EMAIL])"
```

## Setup

1. Build the SDK once: `cd ../../arakoodev && npm install && npm run build`
2. `npm install`
3. AWS credentials with the `comprehend:DetectPiiEntities` permission, using any method the AWS SDK supports (for example `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, `~/.aws/credentials`, or an IAM role), plus `AWS_REGION` (defaults to `us-east-1`).
4. `OPENAI_API_KEY` for the `/chat` endpoint

## Run

Only redact (no LLM involved):

```bash
npm run redact -- "Hi, I'm John Doe, email john.doe@example.com, phone +1 202 555 0143"
```

Server:

```bash
npm start
curl -X POST localhost:3000/redact -H 'content-type: application/json' -d '{"text":"I am John Doe, john@doe.com"}'
curl -X POST localhost:3000/chat   -H 'content-type: application/json' -d '{"question":"Write a short thank-you note to John Doe (john@doe.com)"}'
```

`/chat` returns the prompt that was actually sent to the LLM (`sentToLLM`) and the answer.

## Options

`new ComprehendRedactor({ ... })`:

| option | default | |
| --- | --- | --- |
| `region`, `credentials`, `endpoint`, `client` | AWS defaults | how to reach Comprehend |
| `languageCode` | `"en"` | language of the text |
| `entityTypes` | all | only redact these types, e.g. `["EMAIL", "PHONE"]` |
| `minScore` | `0.5` | minimum confidence |
| `mode` | `"entityType"` | `"entityType"` → `[EMAIL]`, `"mask"` → `*****` |
| `maskCharacter` | `"*"` | used by `"mask"` |

Texts longer than Comprehend's 100 KB limit are split into several requests automatically.
