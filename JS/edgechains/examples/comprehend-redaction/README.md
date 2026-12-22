# Redact prompt text with Amazon Comprehend

This example uses the optional `@arakoodev/edgechains.js/ai/comprehend` entry point.
Install `rxjs` and `@aws-sdk/client-comprehend` alongside the SDK when using that entry point.
The commands below build the local SDK and run the example with Node.js 24 and npm.

## Try it offline

From the repository root, run the following commands.

```sh
cd JS/edgechains/arakoodev
npm install --ignore-scripts
npx tsc -b
npx vitest run src/ai/src/tests/comprehend.test.ts
cd ../examples/comprehend-redaction
npm install --ignore-scripts
npm start
```

No credentials are needed. The example supplies fixed entity offsets for synthetic
messages and records what a local endpoint receives. Both the email and phone
number should be replaced. The two negative cases assert that no additional
calls are made if detection fails midway or the subscriber cancels.

```text
Endpoint  | Send a receipt to [REDACTED]
Endpoint  | Call [REDACTED] tomorrow.
```

## Connect an existing endpoint

Given a configured EdgeChains OpenAI instance named `ai` and an AWS SDK v3
ComprehendClient named `client`, use the following pattern.

```ts
import { firstValueFrom, of, toArray } from "rxjs";
import { ComprehendRedactor, RedactingEndpoint } from "@arakoodev/edgechains.js/ai/comprehend";

const redactor = new ComprehendRedactor(client, "en");
const endpoint = new RedactingEndpoint(redactor, ai.chat.bind(ai));
const reply = await firstValueFrom(endpoint.call({ prompt: "Contact ana@example.com." }));
const replies = await firstValueFrom(
    of({ prompt: "Call 202-555-0148." }, { prompt: "Summarize this." })
        .pipe(endpoint.operator(), toArray())
);
```

For just the text, use `redactor.redact(text)`. To inspect a copy of the
request before passing it on, use `redactor.redactChat(input)`. Subscriptions
start independent work. The operator queues input snapshots in order. Unsubscribing
aborts pending detection and unsubscribes any inner Observable. A Promise
that has already started at the endpoint can still finish.

## Optional live run

Running `npm start -- --live` sends the synthetic prompt to AWS and, if the
sample email was masked, forwards the result to OpenAI. Both services may charge.
Use the AWS SDK default credential chain with permission to call
`comprehend:DetectPiiEntities` and set `AWS_REGION`, `OPENAI_API_KEY`,
`OPENAI_ORG_ID` and `OPENAI_MODEL` in your environment. Select a model
compatible with the SDK's chat completions call. Keep credentials out of source control.

## Data boundaries

- AWS sees the original prompt or message content. Use this only where that processing is permitted.
- The adapter covers string `prompt` and `messages[].content`. Keep identifiers out of metadata, names, tool arguments and other unexamined fields. Responses are not processed.
- Specify English (`en`, default) or Spanish (`es`). Each nonempty field gets a separate request. The adapter rejects fields above 100,000 UTF-8 bytes instead of splitting a possible match.
- Missing results, malformed offsets and detection failures stop the chain before the endpoint runs. An empty entity list passes the text through. Detection can miss sensitive text, including entities split across messages.
- See the [DetectPiiEntities reference](https://docs.aws.amazon.com/comprehend/latest/APIReference/API_DetectPiiEntities.html) and [PiiEntity offsets](https://docs.aws.amazon.com/comprehend/latest/APIReference/API_PiiEntity.html).
