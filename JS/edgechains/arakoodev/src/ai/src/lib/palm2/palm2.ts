import axios from "axios";

const palm2_base_url = "https://generativelanguage.googleapis.com/v1beta/models";

export type Palm2Model =
    | "gemini-1.5-flash"
    | "gemini-1.5-flash-latest"
    | "gemini-1.5-pro"
    | "gemini-1.5-pro-latest"
    | "gemini-1.0-pro"
    | "gemini-pro"
    | "gemini-pro-vision";

export type Palm2Role = "user" | "model";

export type SafetyCategory =
    | "HARM_CATEGORY_SEXUALLY_EXPLICIT"
    | "HARM_CATEGORY_HATE_SPEECH"
    | "HARM_CATEGORY_HARASSMENT"
    | "HARM_CATEGORY_DANGEROUS_CONTENT";

export type SafetyProbability = "NEGLIGIBLE" | "LOW" | "MEDIUM" | "HIGH";

export type responseMimeType = "text/plain" | "application/json";

export interface SafetyRating {
    category: SafetyCategory;
    probability: SafetyProbability;
}

export interface Palm2ContentPart {
    text: string;
}

export interface Palm2Content {
    role?: Palm2Role;
    parts: Palm2ContentPart[];
}

export interface Candidate {
    content: Palm2Content;
    finishReason: string;
    index: number;
    safetyRatings: SafetyRating[];
}

export interface UsageMetadata {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
}

export interface PromptFeedback {
    blockReason?: string;
    safetyRatings?: SafetyRating[];
}

export interface GenerateContentResponse {
    candidates: Candidate[];
    usageMetadata?: UsageMetadata;
    promptFeedback?: PromptFeedback;
    modelVersion?: string;
}

interface Palm2ConstructionOptions {
    apiKey?: string;
}

interface Palm2ChatOptions {
    model?: Palm2Model;
    role?: Palm2Role;
    max_output_tokens?: number;
    temperature?: number;
    top_p?: number;
    top_k?: number;
    prompt?: string;
    messages?: Palm2Content[];
    responseType?: responseMimeType;
}

interface Palm2ReadableStream {
    on(event: "data", listener: (chunk: any) => void): unknown;
    on(event: "end", listener: () => void): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
}

function extractSSEData(event: string): string {
    const dataLines = event
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("data:"));
    if (dataLines.length === 0) return "";
    return dataLines.map((line) => line.slice(5).trim()).join("");
}

function readSSEStream(stream: Palm2ReadableStream): Promise<string> {
    return new Promise((resolve, reject) => {
        let buffer = "";
        let text = "";
        stream.on("data", (chunk: any) => {
            buffer += chunk.toString();
            let separatorIndex;
            while ((separatorIndex = buffer.indexOf("\n\n")) !== -1) {
                const event = buffer.slice(0, separatorIndex);
                buffer = buffer.slice(separatorIndex + 2);
                const payload = extractSSEData(event);
                if (payload === "[DONE]") {
                    resolve(text);
                    return;
                }
                if (!payload) continue;
                try {
                    const json = JSON.parse(payload);
                    const parts: Palm2ContentPart[] =
                        json?.candidates?.[0]?.content?.parts || [];
                    for (const part of parts) {
                        if (part.text) text += part.text;
                    }
                } catch (error) {
                    console.log("Skipping malformed SSE payload:", payload);
                }
            }
        });
        stream.on("end", () => resolve(text));
        stream.on("error", (error: Error) => reject(error));
    });
}

export class Palm2 {
    apiKey: string;
    constructor(options: Palm2ConstructionOptions) {
        this.apiKey = options.apiKey || process.env.GOOGLE_API_KEY || "";
        this.checkKeys();
    }

    private checkKeys(): void {
        if (!this.apiKey) {
            console.error(
                "API key is missing. Please provide a valid Google API key. You can add it in .env file as GOOGLE_API_KEY"
            );
        }
    }

    private buildContents(chatOptions: Palm2ChatOptions): Palm2Content[] {
        if (chatOptions.prompt) {
            return [
                {
                    role: chatOptions.role || "user",
                    parts: [{ text: chatOptions.prompt }],
                },
            ];
        }
        return chatOptions.messages as Palm2Content[];
    }

    private buildGenerationConfig(chatOptions: Palm2ChatOptions): object {
        return {
            temperature: chatOptions.temperature || 0.7,
            maxOutputTokens: chatOptions.max_output_tokens || 1024,
            topP: chatOptions.top_p || 1,
            topK: chatOptions.top_k || 40,
            responseMimeType: chatOptions.responseType || "text/plain",
        };
    }

    private handleRequestError(error: any): void {
        if (error.response) {
            console.log("Server responded with status code:", error.response.status);
            console.log("Response data:", error.response.data);
        } else if (error.request) {
            console.log("No response received:", error.request);
        } else {
            console.log("Error creating request:", error.message);
        }
    }

    async generateContent(chatOptions: Palm2ChatOptions): Promise<GenerateContentResponse> {
        const response = await axios
            .post(
                `${palm2_base_url}/${chatOptions.model || "gemini-1.5-flash-latest"}:generateContent`,
                {
                    contents: this.buildContents(chatOptions),
                    generationConfig: this.buildGenerationConfig(chatOptions),
                },
                {
                    headers: {
                        "x-goog-api-key": this.apiKey,
                        "content-type": "application/json",
                    },
                }
            )
            .then((response) => {
                return response.data;
            })
            .catch((error) => {
                this.handleRequestError(error);
            });
        if (!response) {
            throw new Error("Palm2 generateContent request failed.");
        }
        return response;
    }

    async streamedGenerateContent(chatOptions: Palm2ChatOptions): Promise<string> {
        const response = await axios
            .post(
                `${palm2_base_url}/${chatOptions.model || "gemini-1.5-flash-latest"}:streamGenerateContent?alt=sse`,
                {
                    contents: this.buildContents(chatOptions),
                    generationConfig: this.buildGenerationConfig(chatOptions),
                },
                {
                    headers: {
                        "x-goog-api-key": this.apiKey,
                        "content-type": "application/json",
                    },
                    responseType: "stream",
                }
            )
            .then((response) => {
                return response.data;
            })
            .catch((error) => {
                this.handleRequestError(error);
            });
        if (!response) {
            throw new Error("Palm2 streamGenerateContent request failed.");
        }
        return readSSEStream(response);
    }
}
