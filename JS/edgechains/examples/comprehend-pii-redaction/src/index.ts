import {
    ComprehendRedactor,
    createComprehendRedactor,
    redactEntities,
    type ComprehendPiiClient,
    type PiiEntity,
} from "@arakoodev/edgechains.js/utils";

/**
 * Worked example for the AWS Comprehend PII redaction utility (issue #290).
 *
 * Default run uses a stub Comprehend client (regex-based) so the example
 * works end to end with no AWS account:
 *
 *     npm start
 *
 * To run it against the real Amazon Comprehend API instead, install
 * `@aws-sdk/client-comprehend`, configure AWS credentials, and pass --aws:
 *
 *     npm start -- --aws
 */

// ---------------------------------------------------------------------------
// Stub client: stands in for Amazon Comprehend's DetectPiiEntities so the
// example runs offline. It finds emails, US SSNs and phone numbers and
// reports them in exactly the shape the real API returns.
// ---------------------------------------------------------------------------

const STUB_PATTERNS: Array<{ type: string; pattern: RegExp }> = [
    { type: "EMAIL", pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
    { type: "SSN", pattern: /\b\d{3}-\d{2}-\d{4}\b/g },
    { type: "PHONE", pattern: /\b\d{3}-\d{3}-\d{4}\b/g },
];

const stubClient: ComprehendPiiClient = {
    async detectPiiEntities(params) {
        const entities: PiiEntity[] = [];
        for (const { type, pattern } of STUB_PATTERNS) {
            for (const match of params.Text.matchAll(pattern)) {
                entities.push({
                    Type: type,
                    BeginOffset: match.index,
                    EndOffset: match.index + match[0].length,
                    Score: 0.99,
                });
            }
        }
        return { Entities: entities };
    },
};

// A conversation transcript like the ones in the AWS blog posts linked
// from issue #290.
const transcript = [
    "Agent: Thanks for calling. Can I get your email for the follow-up?",
    "Customer: Sure, it's maria.garcia@example.com, and my phone is 415-555-0132.",
    "Agent: And to verify the account, the SSN on file?",
    "Customer: It's 123-45-6789. Please don't share that around.",
].join("\n");

async function main(): Promise<void> {
    const useAws = process.argv.includes("--aws");
    const redactor = useAws
        ? await createComprehendRedactor(process.env.AWS_REGION)
        : new ComprehendRedactor(stubClient);

    console.log(`--- Original transcript (${useAws ? "AWS" : "stub"} client) ---`);
    console.log(transcript);

    const redacted = await redactor.redactText(transcript);
    console.log("\n--- Redacted transcript ---");
    console.log(redacted);

    // The pure helper can also be used on its own when the entities come
    // from somewhere else, e.g. a previous DetectPiiEntities call.
    const entities = await redactor.detectPii(transcript);
    console.log("\n--- Entities detected ---");
    for (const entity of entities) {
        console.log(
            `${entity.Type}: "${transcript.slice(entity.BeginOffset, entity.EndOffset)}"`,
        );
    }
    console.log("\nredactEntities() agrees with redactText():", redactEntities(transcript, entities) === redacted);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
