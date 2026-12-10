# Palm2 Chat Example

Chat with Google Generative AI (Palm2 / Gemini) using the `Palm2` endpoint of the EdgeChains JS SDK.
The prompts live in [`jsonnet/main.jsonnet`](./jsonnet/main.jsonnet) and the API key placeholder in [`jsonnet/secrets.jsonnet`](./jsonnet/secrets.jsonnet).

## Installation

1. Install the required dependencies:

    ```bash
    npm install
    ```

## Configuration

Add your Google API key in `jsonnet/secrets.jsonnet`:

```jsonnet
local GOOGLE_API_KEY = "your-google-api-key";
```

You can get a key from the Google AI Studio console: https://aistudio.google.com/app/apikey

## Usage

1. Start the server:

    ```bash
    npm run start
    ```

2. Hit the `POST` endpoint with a question at `http://localhost:3000/chat`.

    ```bash
    body = {
        "question":"hi"
    }
    ```

The server evaluates `jsonnet/main.jsonnet`, which calls the `palm2Call` native
(wired to `src/lib/generateResponse.cts`) to run `Palm2.generateContent` and
returns the model's text as JSON:

    ```json
    { "content": "..." }
    ```
