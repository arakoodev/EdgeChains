local promptTemplate = |||
  You are a helpful assistant that can answer questions based on given question
  Answer the following question: {question}
|||;

local key = std.extVar('openai_api_key');
local UserQuestion = std.extVar('question');

local promptWithQuestion = std.strReplace(promptTemplate, '{question}', UserQuestion + '\n');

local main() =
  // step 1: redact PII from the raw user input before it touches any model
  local redaction = arakoo.native('comprehendRedact')({ text: UserQuestion });
  local safeQuestion = redaction.redacted;
  // step 2: the redacted question flows into the prompt template and onward to the LLM
  local safePrompt = std.strReplace(promptTemplate, '{question}', safeQuestion + '\n');
  local response = arakoo.native('openAICall')({ prompt: safePrompt, openAIApiKey: key });
  { redaction: redaction, response: response };

main()
