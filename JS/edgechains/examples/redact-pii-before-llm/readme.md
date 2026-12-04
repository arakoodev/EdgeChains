# Redact PII Before LLM Example

Demonstrates the `@arakoodev/edgechains.js/comprehend` module: prompts are
stripped of personally identifiable information (emails, names, SSNs,
credit card numbers, ...) with **Amazon Comprehend** _before_ they are sent
to an LLM. The redactor is chained into the existing `OpenAI` endpoint
client with `withRedaction`, so application code keeps calling the plain
OpenAI API while redaction happens transparently.

## How it works

1. `POST /chat` receives a question that may contain PII, e.g.
   `"Summarize the support ticket from John Doe (john.doe@example.com, SSN 123-45-6789)"`.
2. `src/lib/redactedChat.cts` runs `ComprehendRedactor.redactText` to log
   what would be removed, then calls the LLM through
   `redactor.withRedaction(new OpenAI(...))` — the wrapper redacts the
   `prompt`/`messages` of the outgoing call, so the model only ever sees
   the redacted text.
3. The structured answer (zod schema) is returned as JSON.

## Installation

1. Install the required dependencies:

   ```bash
   npm install
   ```

## Configuration

1. Add your OpenAI API key and AWS region in `jsonnet/secrets.jsonnet`:

   ```
   local OPENAI_API_KEY="sk-...";
   local AWS_REGION="us-east-1";
   ```

2. Make AWS credentials available to the AWS SDK's default credential
   chain, e.g.:

   ```bash
   export AWS_ACCESS_KEY_ID=...
   export AWS_SECRET_ACCESS_KEY=...
   ```

   The IAM identity needs the `comprehend:DetectPiiEntities` permission.

## Usage

1. Start the server:

   ```bash
   npm run start
   ```

2. Hit the `POST` endpoint with a question containing PII:

   ```bash
   curl -X POST http://localhost:3000/chat \
     -H 'Content-Type: application/json' \
     -d '{"question": "Draft a reply to John Doe at john.doe@example.com about his card 4111-1111-1111-1111"}'
   ```

   The server log shows the detected entities and the redacted prompt;
   the LLM only receives the redacted version.

## Offline demo (no AWS / OpenAI keys needed)

`demo-offline.cjs` runs the real module with a fake Comprehend client
injected — the same pattern the unit tests use — and prints the prompt
before redaction, the detected entities, the redacted prompt, and what
a wrapped LLM endpoint actually receives:

```bash
cd JS/edgechains/arakoodev
npm install
npm run build
node ../examples/redact-pii-before-llm/demo-offline.cjs
```

## Video

A short Loom walkthrough of this example (PII going in, redacted prompt
reaching the LLM) accompanies the bounty submission for
[issue #290](https://github.com/arakoodev/EdgeChains/issues/290):
https://www.loom.com/share/e457825fce454f2aaaa15e1424aef257
