# Comprehend — PII redaction utility

Redacts personally identifiable information (PII) from text using
[Amazon Comprehend](https://aws.amazon.com/comprehend/)'s
`DetectPiiEntities` API.

## Usage

```ts
import { ComprehendRedactor } from "@arakoodev/edgechains.js/comprehend";

const redactor = new ComprehendRedactor({ region: "us-east-1" });

const { redactedText, entities } = await redactor.redactText(
    "Email me at jane@example.com or call 555-010-1234",
);
// redactedText: "Email me at **************** or call ************"
// entities: the PIIEntity spans that were redacted
```

Credentials are resolved through the standard AWS credential chain
(environment variables, shared config, IAM role, …), or can be passed
explicitly via the `credentials` option.

## Options

| Option              | Default      | Description                                             |
| ------------------- | ------------ | ------------------------------------------------------- |
| `region`            | `us-east-1`  | AWS region (or `AWS_REGION` env var).                   |
| `credentials`       | AWS chain    | Explicit AWS credentials.                               |
| `client`            | new client   | Pre-configured `ComprehendClient` (used for testing).   |
| `languageCode`      | `"en"`       | Input language.                                         |
| `style`             | `"mask"`     | `"mask"` replaces each char with `maskChar`; `"label"` replaces the span with `[TYPE]`. |
| `maskChar`          | `"*"`        | Character used for masking.                             |
| `typesToRedact`     | all types    | Only redact these Comprehend entity types.              |
| `minimumConfidence` | `0`          | Only redact entities at or above this Comprehend score. |

Documents larger than Comprehend's 5000-byte per-request limit are split
into chunks automatically (preferring whitespace boundaries) and entity
offsets are rebased onto the full document.

The pure redaction logic (`applyRedactions`) is exported separately and can
be used with entity spans from any source, without AWS.
