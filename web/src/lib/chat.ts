import { notifyIfExpired } from './auth';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Shown on the widget's model badge. */
export const CHAT_MODEL = 'GPT-OSS 20B';

interface ChatChunk {
  content?: string;
  done?: boolean;
  error?: string;
}

/**
 * Streams a chat completion from the API, calling `onToken` with each
 * incremental piece of text as it arrives.
 *
 * Inference runs on Groq, but the browser never talks to it directly — the
 * Worker holds the API key and re-emits Groq's SSE as NDJSON, which is what
 * this reader consumes.
 *
 * The system prompt is built by the Worker from `context` (what is on screen),
 * so only user and assistant turns are sent from here.
 */
export interface ChatContext {
  model_key?: string;
  diagram_id?: string;
  callout?: string;
}

export async function streamChat(
  context: ChatContext,
  messages: ChatMessage[],
  onToken: (token: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ context, messages }),
    signal,
  });

  if (!res.ok || !res.body) {
    notifyIfExpired(res);
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? `Chat request failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.trim()) continue;
      const chunk = JSON.parse(line) as ChatChunk;
      if (chunk.error) throw new Error(chunk.error);
      if (chunk.content) onToken(chunk.content);
    }
  }
}
