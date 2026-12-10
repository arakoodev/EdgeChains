const { OpenAI } = require("@arakoodev/edgechains.js/ai");

async function openAIEmbedding({ text, openAIApiKey }: any) {
    try {
        const openai = new OpenAI({ apiKey: openAIApiKey });
        const embeddings = await openai.generateEmbeddings({
            input: [text],
            model: "text-embedding-3-small",
        });
        return JSON.stringify(embeddings[0].embedding);
    } catch (error) {
        return JSON.stringify({ error: error ? String(error) : "unknown embedding error" });
    }
}

module.exports = openAIEmbedding;
