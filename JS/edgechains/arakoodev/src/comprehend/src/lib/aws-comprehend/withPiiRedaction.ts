import type { ComprehendRedactor } from "./comprehend.js";

interface Redactor {
  redactText(text: string): Promise<string>;
}

export interface WithPiiRedactionOptions {
  /**
   * Methods of the endpoint whose options are redacted.
   * Defaults to every method that receives an options object with a `prompt` or `messages`.
   */
  methods?: string[];
  /** Called with the original and redacted prompt, e.g. for logging/auditing. */
  onRedact?: (info: {
    method: string;
    original: unknown;
    redacted: unknown;
  }) => void;
}

type MessageLike = { content?: unknown; [key: string]: unknown };

async function redactOptions(
  redactor: Redactor,
  options: Record<string, unknown>,
) {
  const redacted: Record<string, unknown> = { ...options };

  if (typeof options.prompt === "string") {
    redacted.prompt = await redactor.redactText(options.prompt);
  }

  if (Array.isArray(options.messages)) {
    redacted.messages = await Promise.all(
      (options.messages as MessageLike[]).map(async (message) =>
        message && typeof message.content === "string"
          ? { ...message, content: await redactor.redactText(message.content) }
          : message,
      ),
    );
  }

  return redacted;
}

const hasPromptOrMessages = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  ("prompt" in value || "messages" in value);

/**
 * Chains a PII redaction step in front of an endpoint (e.g. `OpenAI`, `GeminiAI`, `LlamaAI`).
 * The returned object has the same API as the endpoint, but `prompt` and `messages[].content`
 * are redacted with Amazon Comprehend before they are sent to the model.
 *
 * ```ts
 * const openai = withPiiRedaction(new OpenAI({ apiKey }), new ComprehendRedactor());
 * await openai.chat({ prompt: "My email is john@doe.com" }); // the model sees "My email is [EMAIL]"
 * ```
 */
export function withPiiRedaction<T extends object>(
  endpoint: T,
  redactor: ComprehendRedactor | Redactor,
  options: WithPiiRedactionOptions = {},
): T {
  const methods = options.methods ? new Set(options.methods) : undefined;

  return new Proxy(endpoint, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || typeof property !== "string") {
        return value;
      }
      if (methods && !methods.has(property)) {
        return value.bind(target);
      }

      return async (...args: unknown[]) => {
        const [first, ...rest] = args;
        if (!hasPromptOrMessages(first)) {
          return value.apply(target, args);
        }
        const redacted = await redactOptions(redactor, first);
        options.onRedact?.({ method: property, original: first, redacted });
        return value.apply(target, [redacted, ...rest]);
      };
    },
  });
}
