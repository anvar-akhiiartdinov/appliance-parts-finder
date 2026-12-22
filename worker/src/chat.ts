// Chat inference via Groq (Llama 3.1 8B).
//
// Replaces the local Ollama server the widget used to call directly
// (the old lib/ollama.ts hardcoded http://localhost:11434, which a deployed
// page cannot reach).
//
// Groq speaks the OpenAI streaming format. Rather than push that shape to the
// client, this module re-emits NDJSON in the framing the existing client
// reader already parses, which keeps streamChat's contract - and therefore
// ChatWidget's logic - unchanged:
//
//   {"content":"..."}   incremental token
//   {"error":"..."}     failure after the stream opened
//   {"done":true}       end of turn

// Groq retires model ids periodically — `llama-3.1-8b-instant` 404'd because
// Meta's chat models were withdrawn from the catalogue entirely (only the
// Prompt Guard classifiers remain). Keep this overridable from wrangler.toml
// so the next retirement is a config change, not a code change.
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface GroqChunk {
  choices?: {
    delta?: {
      content?: string;
      tool_calls?: { function?: { arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  // Groq reports some failures as a frame inside a 200 response rather than an
  // HTTP error, so this must be checked on every frame.
  error?: { message?: string };
}

// Declaring the search tool is what makes gpt-oss usable here.
//
// The widget asks the model, in its system prompt, to reply with a bare
// {"search": "..."} object. gpt-oss cannot comply: Groq's harmony parser reads
// JSON-shaped output as an attempted tool call and, with no tools declared,
// kills the turn with `tool_use_failed` — "Tool choice is none, but model
// called a tool". The model reasons its way to the right answer and then the
// reply is discarded.
//
// So the tool is declared for real, and a call to it is translated back into
// the bare-JSON shape the widget already parses. The client contract is
// unchanged; the model gets to use the mechanism it actually has.
const SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for current information such as prices, stock status, or where to buy a part.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The search query' } },
      required: ['query'],
    },
  },
};

/**
 * Streams a completion from Groq, transformed to NDJSON.
 *
 * The model is fixed server-side and only `messages` is taken from the caller,
 * so this endpoint cannot be used as an open proxy to arbitrary Groq models.
 */
export async function streamGroq(
  apiKey: string,
  messages: ChatMessage[],
  signal: AbortSignal,
  model: string = DEFAULT_GROQ_MODEL,
  webSearch = true,
): Promise<Response> {
  const body: Record<string, unknown> = { model, messages, stream: true };
  // With search off (the demo), no tool is declared and the prompt says so.
  if (webSearch) {
    body.tools = [SEARCH_TOOL];
    body.tool_choice = 'auto';
  }

  // gpt-oss are reasoning models, and their chain of thought must not land in
  // `content`: the widget decides text-vs-tool-call from the first non-space
  // character, so any preamble before the bare JSON makes a tool call read as
  // prose.
  //
  // 'parsed' routes reasoning to its own `delta.reasoning` field, which this
  // module ignores, leaving `content` clean. 'hidden' was tried first and was
  // wrong: on turns where the model chose to emit a tool call it suppressed
  // the reply entirely, so the request streamed zero content frames and the
  // chat bubble stayed silent with no error.
  if (model.startsWith('openai/gpt-oss')) body.reasoning_format = 'parsed';

  const upstream = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '');
    throw new Error(`Groq request failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = upstream.body.getReader();

  // An explicit pump loop, deliberately NOT a ReadableStream `pull` source.
  //
  // With a pull source, a cycle that parses a chunk but emits nothing — the
  // opening `{"role":"assistant"}` delta, or the terminating `[DONE]` — leaves
  // the queue empty, and `pull` was not reliably called again afterwards. The
  // upstream's end-of-stream was therefore never observed, the response never
  // closed, and Cloudflare killed the request with "your Worker's code had hung
  // and would never generate a response". Awaiting the writer here applies
  // backpressure just as well without depending on pull re-entry.
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  void (async () => {
    let buffer = '';
    let toolArgs = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        // SSE frames arrive as `data: {...}` lines. A chunk boundary can split
        // a line, so hold the remainder until the next read.
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;

          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') continue; // the done frame is written below

          try {
            const chunk = JSON.parse(payload) as GroqChunk;

            if (chunk.error) {
              throw new Error(chunk.error.message ?? 'Groq reported an error mid-stream');
            }

            const choice = chunk.choices?.[0];

            const content = choice?.delta?.content;
            if (content) {
              await writer.write(encoder.encode(JSON.stringify({ content }) + '\n'));
            }

            // Tool-call arguments stream in fragments and are only valid JSON
            // once complete, so accumulate and emit on finish.
            const args = choice?.delta?.tool_calls?.[0]?.function?.arguments;
            if (args) toolArgs += args;

            if (choice?.finish_reason === 'tool_calls' && toolArgs) {
              const query = (JSON.parse(toolArgs) as { query?: string }).query;
              if (query) {
                await writer.write(
                  encoder.encode(JSON.stringify({ content: JSON.stringify({ search: query }) }) + '\n'),
                );
              }
              toolArgs = '';
            }
          } catch (err) {
            // A malformed frame is not worth aborting a turn over, but an error
            // frame from Groq is — rethrow those so they reach the client.
            if (err instanceof Error && !(err instanceof SyntaxError)) throw err;
          }
        }
      }
      await writer.write(encoder.encode(JSON.stringify({ done: true }) + '\n'));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Stream failed';
      await writer
        .write(encoder.encode(JSON.stringify({ error: message }) + '\n'))
        .catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  })();

  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' },
  });
}
