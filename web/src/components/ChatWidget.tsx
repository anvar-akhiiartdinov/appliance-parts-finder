import { useEffect, useRef, useState } from 'react';
import type { Callout, Diagram, Model } from '../types';
import { renderMarkdown } from '../lib/markdown';
import { CHAT_MODEL, streamChat } from '../lib/chat';
import type { ChatMessage } from '../lib/chat';
import { formatSearchResults, searchWeb } from '../lib/search';

interface ChatWidgetProps {
  activeModel: Model | null;
  activeDiagram: Diagram | null;
  selectedCallout: Callout | null;
  /**
   * Controlled by App so the mobile part sheet can hand the user straight to
   * the chat with the selected part still in context.
   */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface DisplayMessage {
  role: 'user' | 'assistant' | 'status';
  content: string;
}

// Tool-calling loop stops recursing after this many searches in a single
// turn, so a confused model can't loop forever burning the search quota.
const MAX_SEARCH_HOPS = 2;

function parseSearchQueryFromJson(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.search === 'string') return obj.search;
  if (typeof obj.query === 'string') return obj.query;
  const args = obj.arguments as Record<string, unknown> | undefined;
  if (args && typeof args.query === 'string') return args.query;
  return null;
}

// The model is told to reply with bare JSON, but small local models don't
// always comply — wrap it in a ```json fence, add a stray sentence, etc.
// Try the strict case first, then peel off common wrapping before giving up.
function tryParseSearchQuery(raw: string): string | null {
  const direct = parseSearchQueryFromJson(raw);
  if (direct) return direct;

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) {
    const fromFence = parseSearchQueryFromJson(fenced[1]);
    if (fromFence) return fromFence;
  }

  const braced = raw.match(/\{[^{}]*"(?:search|query)"[^{}]*\}/);
  if (braced) return parseSearchQueryFromJson(braced[0]);

  return null;
}

export function ChatWidget({
  activeModel,
  activeDiagram,
  selectedCallout,
  open,
  onOpenChange,
}: ChatWidgetProps) {
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // The full conversation sent to the model, including hidden tool-call/
  // tool-result turns that aren't rendered as chat bubbles.
  const historyRef = useRef<ChatMessage[]>([]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, open]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  // The assistant is only ever told about the part/diagram currently on
  // screen, but message history persists across renders — so switching
  // selection without clearing it would leave stale Q&A about the old part
  // in the prompt, and a small local model anchors on that over the
  // (correctly updated) system message. Reset the thread when the
  // underlying context actually changes.
  const contextRef = useRef({ model: activeModel?.key, diagram: activeDiagram?.diagram_id, callout: selectedCallout?.number });
  useEffect(() => {
    const prev = contextRef.current;
    const next = { model: activeModel?.key, diagram: activeDiagram?.diagram_id, callout: selectedCallout?.number };
    if (prev.model !== next.model || prev.diagram !== next.diagram || prev.callout !== next.callout) {
      contextRef.current = next;
      abortRef.current?.abort();
      setIsStreaming(false);
      setMessages([]);
      setError(null);
      historyRef.current = [];
    }
  }, [activeModel?.key, activeDiagram?.diagram_id, selectedCallout?.number]);

  function appendBubble(message: DisplayMessage) {
    setMessages((prev) => [...prev, message]);
  }

  function updateLastBubble(content: string) {
    setMessages((prev) => {
      const updated = [...prev];
      updated[updated.length - 1] = { ...updated[updated.length - 1], content };
      return updated;
    });
  }

  async function runTurn(signal: AbortSignal, hop: number) {
    appendBubble({ role: 'assistant', content: '' });

    // The Worker builds the system prompt from these ids (what is on screen).
    const context = {
      model_key: activeModel?.key,
      diagram_id: activeDiagram?.diagram_id,
      callout: selectedCallout?.number,
    };
    const payload: ChatMessage[] = [...historyRef.current];

    let full = '';
    let mode: 'undetermined' | 'text' | 'tool' = 'undetermined';

    await streamChat(
      context,
      payload,
      (token) => {
        full += token;
        if (mode === 'undetermined') {
          const trimmed = full.trimStart();
          if (!trimmed) return;
          // '`' covers a model wrapping the tool-call JSON in a ```json fence
          // instead of replying with the bare object as instructed.
          mode = trimmed[0] === '{' || trimmed[0] === '`' ? 'tool' : 'text';
          if (mode === 'tool') {
            updateLastBubble('…');
            return;
          }
        }
        if (mode === 'text') updateLastBubble(full);
      },
      signal,
    );

    const query = (mode as string) === 'tool' ? tryParseSearchQuery(full) : null;

    if (query && hop < MAX_SEARCH_HOPS) {
      historyRef.current = [...historyRef.current, { role: 'assistant', content: full }];
      updateLastBubble(`🔎 Searching the web for "${query}"…`);

      try {
        const results = await searchWeb(query, signal);
        historyRef.current = [
          ...historyRef.current,
          {
            role: 'user',
            content: `Search results for "${query}":\n\n${formatSearchResults(results)}\n\nUsing these results, answer the original question. Mention that this came from a web search, and list each relevant source with its price, availability, and URL as instructed.`,
          },
        ];
      } catch (err) {
        if (signal.aborted) return;
        historyRef.current = [
          ...historyRef.current,
          { role: 'user', content: `The web search failed: ${err instanceof Error ? err.message : 'unknown error'}. Answer as best you can without it, and mention the search failed.` },
        ];
      }

      await runTurn(signal, hop + 1);
      return;
    }

    // Not a (usable) tool call — treat the full text as the final answer.
    // Covers plain text replies and malformed tool-call JSON alike.
    updateLastBubble(full);
    historyRef.current = [...historyRef.current, { role: 'assistant', content: full }];
  }

  async function send() {
    const text = input.trim();
    if (!text || isStreaming) return;

    historyRef.current = [...historyRef.current, { role: 'user', content: text }];
    appendBubble({ role: 'user', content: text });
    setInput('');
    setError(null);
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await runTurn(controller.signal, 0);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Something went wrong talking to the assistant.');
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  }

  function stop() {
    abortRef.current?.abort();
    setIsStreaming(false);
  }

  return (
    <div className="chat-widget">
      {open && (
        <div className="chat-panel">
          <div className="chat-panel-header">
            <span>Parts Assistant</span>
            <span className="chat-model-badge">{CHAT_MODEL}</span>
            <button className="chat-close" onClick={() => onOpenChange(false)} aria-label="Close chat">
              ×
            </button>
          </div>

          <div className="chat-messages" ref={scrollRef}>
            {messages.length === 0 && (
              <p className="chat-empty">
                Ask about the part or diagram you're viewing, or about pricing/availability elsewhere on the web.
                Chat runs on Groq; web searches go out to Brave Search.
              </p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`chat-bubble chat-bubble-${m.role}`}>
                {m.content
                  ? // Only the assistant writes Markdown; user text is shown
                    // exactly as typed.
                    m.role === 'assistant'
                    ? renderMarkdown(m.content)
                    : m.content
                  : isStreaming && i === messages.length - 1
                    ? '…'
                    : ''}
              </div>
            ))}
            {error && <div className="chat-bubble chat-bubble-error">{error}</div>}
          </div>

          <form
            className="chat-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <input
              className="chat-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about this part…"
              disabled={isStreaming}
            />
            {isStreaming ? (
              <button type="button" className="chat-send" onClick={stop}>
                Stop
              </button>
            ) : (
              <button type="submit" className="chat-send" disabled={!input.trim()}>
                Send
              </button>
            )}
          </form>
        </div>
      )}

      <button className="chat-toggle" onClick={() => onOpenChange(!open)}>
        {open ? 'Close chat' : 'Chat'}
      </button>
    </div>
  );
}
