const { Palm2AI } = require("@arakoodev/edgechains.js/ai");
const jsonnet = require("@arakoodev/jsonnet");

// Load prompts from jsonnet (NOT hardcoded here). The jsonnet file lives at
// ../jsonnet/main.jsonnet relative to this example root.
async function palm2Call({ question, palm2ApiKey }: any) {
    try {
        const j = new jsonnet.Jsonnet();
        const config = JSON.parse(j.evaluateFile("./jsonnet/main.jsonnet"));
        const prompt = question
            ? config.prompt_template.replace("%s", question)
            : config.default_prompt;

        const palm2 = new Palm2AI({ apiKey: palm2ApiKey });
        const res = await palm2.chat({
            prompt,
            model: config.model,
            temperature: config.temperature,
            max_output_tokens: config.max_output_tokens,
        });
        return res.candidates?.[0]?.content?.parts?.[0]?.text ?? JSON.stringify(res);
    } catch (error) {
        return error;
    }
}

module.exports = palm2Call;