/**
 * Offline demo for issue #290: redact PII in prompts before an endpoint receives them.
 * Swap the mock client for `new ComprehendPIIRedactor({ region: "us-east-1" })` and the
 * stub endpoint for `new OpenAI({ apiKey: process.env.OPENAI_API_KEY })` in real use.
 */
import { ComprehendPIIRedactor, withPiiRedaction } from "@arakoodev/edgechains.js/ai";

const prompt = "Summarise this ticket: customer jane@example.com called from 555-0100";
const mockComprehend = {
    async detectPiiEntities(input: { Text: string }) {
        return {
            Entities: [
                { Type: "EMAIL", Score: 0.99, BeginOffset: input.Text.indexOf("jane@example.com"), EndOffset: input.Text.indexOf("jane@example.com") + "jane@example.com".length },
                { Type: "PHONE", Score: 0.95, BeginOffset: input.Text.indexOf("555-0100"), EndOffset: input.Text.indexOf("555-0100") + "555-0100".length },
            ],
        };
    },
};
let seen = "";
const stubEndpoint = {
    async chat(options: { prompt?: string }) {
        seen = options.prompt ?? "";
        return { content: "done" };
    },
};
const redactor = new ComprehendPIIRedactor({ client: mockComprehend });
const endpoint = withPiiRedaction(stubEndpoint, redactor);
const result = await redactor.redact(prompt);
console.log(`[redacted prompt] ${result.text}`);
await endpoint.chat({ prompt });
console.log(`[endpoint received] ${seen}`);
console.log(`[redactions] ${result.redactions.map((r) => `${r.type} ${r.score}`).join(", ")}`);
