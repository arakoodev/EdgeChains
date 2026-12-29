/** Native jsonnet binding: chat completion against the OpenAI endpoint class. */
module.exports = async function generateResponse(input) {
    const { OpenAI } = require("@arakoodev/edgechains.js/ai");
    const openai = new OpenAI({ apiKey: input.openAIApiKey });
    const res = await openai.chat({ prompt: input.prompt });
    return res;
};
