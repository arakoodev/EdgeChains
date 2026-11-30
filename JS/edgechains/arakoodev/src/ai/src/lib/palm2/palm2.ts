import axios from "axios";
import { retry } from "@lifeomic/attempt";

// Google deprecated the standalone Palm2 (PaLM 2) generative language endpoints in
// favour of the Gemini generative-language API on the same host. Per maintainer
// guidance (issue #279) Palm2AI targets the `gemini-pro:generateContent` surface so
// the SDK keeps a Palm2-compatible class while using the supported backend.
const PALM2_URL =
    "https://generativelanguage.googleapis.com/v1/models/gemini-pro:generateContent";

export interface Palm2AIConstructionOptions {
    apiKey?: string;
}

export type Palm2SafetyCategory =
    | "HARM_CATEGORY_SEXUALLY_EXPLICIT"
    | "HARM_CATEGORY_HATE_SPEECH"
    | "HARM_CATEGORY_HARASSMENT"
    | "HARM_CATEGORY_DANGEROUS_CONTENT";

export type Palm2SafetyProbability = "NEGLIGIBLE" | "LOW" | "MEDIUM" | "HIGH";

export type Palm2SafetyRating = {
    category: Palm2SafetyCategory;
    probability: Palm2SafetyProbability;
};

export type Palm2ContentPart = {
    text: string;
};

export type Palm2Content = {
    parts: Palm2ContentPart[];
    role: string;
};

export type Palm2Candidate = {
    content: Palm2Content;
    finishReason: string;
    index: number;
    safetyRatings: Palm2SafetyRating[];
};

export type Palm2UsageMetadata = {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
};

export type Palm2Response = {
    candidates: Palm2Candidate[];
    usageMetadata: Palm2UsageMetadata;
};

export type Palm2ResponseMimeType = "text/plain" | "application/json";

export interface Palm2ChatOptions {
    model?: string;
    max_output_tokens?: number;
    temperature?: number;
    prompt: string;
    max_retry?: number;
    responseType?: Palm2ResponseMimeType;
    delay?: number;
}

export class Palm2AI {
    apiKey: string;

    constructor(options: Palm2AIConstructionOptions) {
        this.apiKey = options.apiKey || process.env.PALM2_API_KEY || process.env.GEMINI_API_KEY || "";
    }

    // Pure helpers (unit-testable without network) ------------------------------
    buildRequestBody(prompt: string): string {
        return JSON.stringify({
            contents: [
                {
                    role: "user",
                    parts: [{ text: prompt }],
                },
            ],
        });
    }

    buildUrl(model = "gemini-pro"): string {
        return `https://generativelanguage.googleapis.com/v1/models/${model}:generateContent`;
    }

    async chat(chatOptions: Palm2ChatOptions): Promise<Palm2Response> {
        const data = this.buildRequestBody(chatOptions.prompt);

        const config = {
            method: "post",
            maxBodyLength: Infinity,
            url: this.buildUrl(chatOptions.model),
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": this.apiKey,
            },
            temperature: chatOptions.temperature || "0.7",
            responseMimeType: chatOptions.responseType || "text/plain",
            max_output_tokens: chatOptions.max_output_tokens || 1024,
            data,
        };

        return await retry(
            async () => {
                return (await axios.request(config)).data;
            },
            { maxAttempts: chatOptions.max_retry || 3, delay: chatOptions.delay || 200 }
        );
    }
}