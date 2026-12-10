local promptTemplate = |||
  You are a helpful assistant that answers questions based on the retrieved context below.
  If the context does not contain the answer, say you don't know.

  Context:
  {context}

  Answer the following question:
  {question}
|||;

local openaiKey = std.extVar('openai_api_key');
local question = std.extVar('question');
local collection = std.extVar('collection');
local qdrantHost = std.extVar('qdrant_host');
local qdrantPort = std.extVar('qdrant_port');
local qdrantApiKey = std.extVar('qdrant_api_key');

local questionVector = arakoo.native('openAIEmbedding')({ text: question, openAIApiKey: openaiKey });
local context = arakoo.native('qdrantSearch')({
    vector: questionVector,
    collection: collection,
    limit: 3,
    host: qdrantHost,
    port: qdrantPort,
    apiKey: qdrantApiKey,
});

local promptWithContext = std.strReplace(promptTemplate, '{context}', context);
local promptWithQuestion = std.strReplace(promptWithContext, '{question}', question);

local main() =
  local response = arakoo.native('openAICall')({ prompt: promptWithQuestion, openAIApiKey: openaiKey });
  response;

main()
