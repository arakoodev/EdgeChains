import { registerComprehendTsLoader } from "../../arakoodev/src/ai/src/tests/tsLoader.mjs";

registerComprehendTsLoader();

const { AWSComprehendPiiRedactor, RedactionMiddleware } = await import(
    "../../arakoodev/src/ai/src/lib/comprehend/index.ts"
);

function detectWithRegexMock(text) {
    const entities = [];
    const patterns = [
        { type: "EMAIL", regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, score: 0.99 },
        { type: "PHONE", regex: /\b\d{3}-\d{3}-\d{4}\b/g, score: 0.96 },
        { type: "SSN", regex: /\b\d{3}-\d{2}-\d{4}\b/g, score: 0.98 },
    ];
    for (const { type, regex, score } of patterns) {
        for (const match of text.matchAll(regex)) {
            entities.push({
                Type: type,
                Score: score,
                BeginOffset: match.index,
                EndOffset: match.index + match[0].length,
            });
        }
    }
    return entities;
}

const mockClient = {
    async send(command) {
        const text = command?.input?.Text ?? "";
        return { Entities: detectWithRegexMock(text) };
    },
};

const redactor = new AWSComprehendPiiRedactor({
    client: mockClient,
    commandFactory: (input) => ({ input }),
    confidenceThreshold: 0.5,
    maskMode: "placeholder",
});

const mockOpenAI = {
    async chat(options) {
        return { content: `LLM received: ${JSON.stringify(options.prompt ?? options.messages)}` };
    },
};

const singlePrompt = "Reach me at alice@example.com or 555-123-4567 (SSN 123-45-6789).";
const protectedEndpoint = new RedactionMiddleware(redactor).wrap(mockOpenAI);
const reply = await protectedEndpoint.chat({ prompt: singlePrompt });
console.log("1) Single prompt:", reply.content);

const transcript = [
    { role: "user", content: "My email is bob@corp.io" },
    { role: "assistant", content: "Thanks, I will call 415-555-0199 soon." },
];
const transcriptRes = await redactor.redactTranscript(transcript);
console.log("2) Transcript redacted:", JSON.stringify(transcriptRes.redactedMessages));

await new Promise((resolve) => {
    redactor.toObservable("Observable email: carol@example.org").subscribe({
        next: (res) => console.log("3) Observable:", res.redactedText),
        complete: resolve,
    });
});
