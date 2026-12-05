// A chat endpoint that never sends PII to OpenAI:
// the prompt goes through Amazon Comprehend first (chained with withPiiRedaction).
import { ArakooServer } from "@arakoodev/edgechains.js/arakooserver";
import { OpenAI } from "@arakoodev/edgechains.js/ai";
import { withPiiRedaction } from "@arakoodev/edgechains.js/comprehend";
import { redactor } from "./redactor.js";

const server = new ArakooServer();
const app = server.createApp();

let lastRedactedPrompt = "";
const openai = withPiiRedaction(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), redactor, {
    onRedact: ({ redacted }) => {
        lastRedactedPrompt = (redacted as { prompt?: string }).prompt ?? "";
    },
});

app.post("/chat", async (c: any) => {
    const { question } = await c.req.json();
    const answer = await openai.chat({ prompt: question, max_tokens: 200 });
    return c.json({ sentToLLM: lastRedactedPrompt, answer: answer.content });
});

// Only redacts, handy to see what would be sent to the LLM
app.post("/redact", async (c: any) => {
    const { text } = await c.req.json();
    return c.json(await redactor.redact(text));
});

const port = Number(process.env.PORT || 3000);
server.listen(port);
console.log(`listening on http://localhost:${port}`);
