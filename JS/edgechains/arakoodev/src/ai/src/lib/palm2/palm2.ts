import axios from "axios";
import { retry } from "@lifeomic/attempt";

interface Palm2AIConstructionOptions {
    apiKey?: string;
}

type Palm2Candidate = {
    output: string;
    safetyRatings: Array<{
        category: string;
        probability: string;
    }>;
    citationMetadata?: {
        citationSources: Array<{
            startIndex?: number;
            endIndex?: number;
            uri?: string;
            license?: string;
        }>;
    };
};

type Palm2Response = {
    candidates: Palm2Candidate[];
    filters?: Array<{
        reason?: string;
        message?: string;
    }>;
    safetyFeedback?: Array<any>;
};

interface Palm2ChatOptions {
    model?: string;
    temperature?: number;
    candidateCount?: number;
    maxOutputTokens?: number;
    topP?: number;
    topK?: number;
    prompt: string;
    max_retry?: number;
    delay?: number;
}

export class Palm2AI {
    apiKey: string;
    constructor(options: Palm2AIConstructionOptions) {
        this.apiKey = options.apiKey || process.env.PALM2_API_KEY || process.env.GOOGLE_API_KEY || "";
    }

    async chat(chatOptions: Palm2ChatOptions): Promise<Palm2Response> {
        const model = chatOptions.model || "chat-bison-001";
        const url = `https://generativelanguage.googleapis.com/v1beta2/models/${model}:generateText`;

        let data = JSON.stringify({
            prompt: {
                text: chatOptions.prompt,
            },
            temperature: chatOptions.temperature !== undefined ? chatOptions.temperature : 0.7,
            candidateCount: chatOptions.candidateCount || 1,
            maxOutputTokens: chatOptions.maxOutputTokens || 1024,
            topP: chatOptions.topP,
            topK: chatOptions.topK,
        });

        let config = {
            method: "post",
            maxBodyLength: Infinity,
            url,
            headers: {
                "Content-Type": "application/json",
            },
            params: {
                key: this.apiKey,
            },
            data: data,
        };

        return await retry(
            async () => {
                return (await axios.request(config)).data;
            },
            { maxAttempts: chatOptions.max_retry || 3, delay: chatOptions.delay || 200 }
        );
    }
}
