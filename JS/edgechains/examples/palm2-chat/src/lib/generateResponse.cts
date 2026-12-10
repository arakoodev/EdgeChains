const { Palm2 } = require("@arakoodev/edgechains.js/ai");

async function palm2Call({ prompt, googleApiKey }: any) {
    try {
        const palm2 = new Palm2({ apiKey: googleApiKey });
        const response = await palm2.generateContent({ prompt });
        const content = (response?.candidates?.[0]?.content?.parts || [])
            .map((part: any) => part.text)
            .join("");
        return JSON.stringify({ content });
    } catch (error) {
        return JSON.stringify({ error: String(error) });
    }
}

module.exports = palm2Call;
