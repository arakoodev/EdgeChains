import { Palm2AI } from "@arakoodev/edgechains.js";
import Jsonnet from "@arakoodev/jsonnet";
import * as fs from "fs";
import * as path from "path";

export async function generatePalm2Response() {
    const jsonnet = new Jsonnet();
    const jsonnetStr = fs.readFileSync(path.join(__dirname, "../../jsonnet/palm2.jsonnet"), "utf-8");
    const evaluated = jsonnet.evaluateSnippet(jsonnetStr);
    const config = JSON.parse(evaluated);

    const palm = new Palm2AI({ apiKey: process.env.PALM2_API_KEY || "" });
    const response = await palm.chat({
        model: config.model,
        prompt: config.prompt,
        temperature: config.temperature,
        maxOutputTokens: config.maxOutputTokens,
    });

    return response;
}
