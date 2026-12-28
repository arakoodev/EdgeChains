# Comprehend PII Redaction Example

A full working example of the AWS Comprehend PII redaction utility added in
the `utils` module (`@arakoodev/edgechains.js/utils`) for issue #290,
following the use case in the AWS blog posts linked from that issue:
redacting PII from conversation transcripts.

The example redacts a sample support-call transcript: it detects email
addresses, phone numbers and SSNs and replaces each one with a `[TYPE]`
mask, e.g. `[EMAIL]`.

## Usage

By default the example runs against a stub Comprehend client (regex-based,
returns entities in the same shape as the real `DetectPiiEntities` API), so
it works end to end with **no AWS account**:

```bash
npm install
npm start
```

To run it against the real Amazon Comprehend API instead, install the AWS
SDK v3 Comprehend client, configure AWS credentials, and pass `--aws`
(optionally with `AWS_REGION` set):

```bash
npm install @aws-sdk/client-comprehend
npm start -- --aws
```

## What it shows

- `new ComprehendRedactor(client)` with an injected client (the stub here;
  any object with a `detectPiiEntities` method works).
- `createComprehendRedactor(region?)` for the real AWS SDK v3 client.
- `redactor.redactText(text)` — detect + mask in one call.
- `redactor.detectPii(text)` and the pure `redactEntities(text, entities)`
  helper for callers that already have entity spans.

A recorded demo of this utility running is attached to the pull request.
