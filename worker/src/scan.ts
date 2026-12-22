// Reading an appliance model number off a photo of its rating plate, via Groq.
//
// Separate from chat.ts because almost nothing is shared: this is a one-shot
// non-streaming call to a different model with a different response contract.
// What *is* shared is the shape of the mistakes Groq makes, so the two files
// repeat the same two defences — a 200 response carrying an error body, and a
// reasoning model leaking its chain of thought into `content`.
//
// This returns candidate *strings*, not catalogue hits. The whole model index
// is already in the browser from /api/index, so the fuzzy match runs there
// (dashboard/src/lib/modelMatch.ts) and this stays a pure OCR proxy.

/**
 * The vision model. Deliberately NOT GROQ_MODEL: openai/gpt-oss-20b is
 * text-only and rejects an image content part outright.
 *
 * Groq exposes exactly two image-capable models, qwen/qwen3.6-27b and
 * qwen/qwen3.8-27b. Either works; 3.8 is the newer, 3.6 is ~25% cheaper on
 * prompt tokens and was equally accurate on test plates. Neither is a gpt-oss
 * model, so the harmony-parser trap documented in chat.ts does not apply here.
 *
 * Overridable from wrangler.toml for the same reason GROQ_MODEL is: Groq
 * retires model ids, and llama-3.1-8b-instant already 404'd on us once. To see
 * what is currently live:
 *
 *   curl -s https://api.groq.com/openai/v1/models \
 *     -H "Authorization: Bearer $GROQ_API_KEY" \
 *     | jq -r '.data[] | select(.input_modalities | index("image")) | .id'
 */
export const DEFAULT_GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

/**
 * Beyond the best reading, at most this many alternates are kept.
 *
 * Capped here rather than in the schema because strict json_schema validators
 * reject unsupported keywords like maxItems. The cap matters: consumer-side,
 * rankModelCandidates keeps each model's *best* score across readings, so an
 * extra noisy alternate can only ever promote a wrong model, never demote the
 * right one. Three is the point past which the model is hedging, not reading.
 */
const MAX_ALTERNATES = 3;

/** Plausible bounds for a model number, used to discard obvious noise. */
const MIN_CANDIDATE_LENGTH = 3;
const MAX_CANDIDATE_LENGTH = 40;

/**
 * Confirmed working on qwen/qwen3.8-27b by a live call, despite the models
 * endpoint not listing `structured_outputs` in supported_features for it — that
 * metadata is stale. If a future model id rejects json_schema, the one-line
 * fallback is `response_format: { type: 'json_object' }`; the prompt already
 * describes the shape, and parseLoose() below already tolerates the looser
 * output that comes back.
 */
const PLATE_SCHEMA = {
  name: 'plate_reading',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['model', 'alternates', 'brand', 'serial'],
    properties: {
      model: {
        type: ['string', 'null'],
        description: 'The model number exactly as printed, or null if none is legible.',
      },
      alternates: {
        type: 'array',
        items: { type: 'string' },
        description: 'Other plausible readings of the same model number, best first.',
      },
      brand: { type: ['string', 'null'], description: 'Brand name printed on the plate.' },
      serial: { type: ['string', 'null'], description: 'The serial number, if present.' },
    },
  },
};

// Character-length and leading-digit claims below are counted from the real
// corpus (826 model directories under callout-detector/outputs): lengths run
// 7-17 with a mode of 10 then 12, and 24 of the 826 start with a digit. A
// prompt asserting "8-14 characters, starts with letters" would actively
// mislead the model on those.
//
// The confusable pairs are exactly CONFUSABLE_GROUPS in
// dashboard/src/lib/modelMatch.ts — this prompt asks the model to produce
// precisely the variation the matcher is tuned to forgive, so the two lists
// must stay in step.
const PLATE_PROMPT = `Read the rating plate (the model/serial sticker or stamped plate) in this photo of a home appliance, and report the MODEL NUMBER as JSON.

Which number is the MODEL number
- It is the field labelled MODEL, MODEL NO., MOD., MODEL NUMBER, M/N, MODELO, or MODEL/TYPE.
- On US appliances it runs 7 to 17 characters, mixes letters and digits, and often ends in a digit or a two-letter colour code: WDT750SAHZ0, MVWB855DW4, GDT650SYV1FS, KDFE104HBL0, HTX24EASK0WW.
- It may START with a digit. 7MWFC9822HC1, 8TWFW5620HW0 and 7MMVW7230LC0 are real Whirlpool and Maytag model numbers.
- LG and Samsung plates print a suffix after a slash or hyphen, as in DV36J4000EW/A3 or RB12J8896S4/AA-00. Include it, exactly as printed.
- It is NOT the SERIAL number (SERIAL, SER. NO., S/N). Serials are usually longer, usually start with letters encoding a plant and a date, and carry no colour suffix. Put the serial in the "serial" field so it does not get confused with the model.
- It is NOT a catalog, part, kit, stock, UPC, PNC, FD or "TYPE" code; not a CSA/UL/ETL listing or file number; not a wiring-diagram number; not a capacity, voltage, amperage, Hz, kWh, refrigerant charge or pressure figure; and not a date code.
- If two fields both look like model numbers, put the one whose label most clearly says MODEL in "model" and the other in "alternates".

Reading ambiguous characters
- Stamped and laser-etched plates make 0/O, 1/I/L, 5/S, 8/B, 2/Z and 6/G hard to tell apart. Put your single best reading in "model", then add to "alternates" the same string with one ambiguous character swapped for its look-alike — one entry per plausible swap, at most ${MAX_ALTERNATES}.
- Also use "alternates" when a character is obscured by glare, dirt or a screw head: best reading in "model", next most likely in "alternates".
- If the plate is sharp and unambiguous, return an empty "alternates" array. Do not manufacture doubt.
- Never pad to a length, never guess at characters you cannot see, never expand an abbreviation. Report only what is printed. Preserve hyphens, slashes and spaces as printed.

If there is no legible model number, or this is not a photo of a rating plate, return {"model": null, "alternates": [], "brand": null, "serial": null}.`;

export interface PlateReading {
  /** Best reading first, then alternates. Empty when nothing was legible. */
  candidates: string[];
  brand: string | null;
  serial: string | null;
}

interface GroqCompletion {
  choices?: { message?: { content?: string } }[];
  // Groq reports some failures as a body inside a 200 response rather than an
  // HTTP error, so this must be checked before choices is read.
  error?: { message?: string };
}

interface RawReading {
  model?: unknown;
  alternates?: unknown;
  brand?: unknown;
  serial?: unknown;
}

/**
 * Reads a model number off a rating-plate photo.
 *
 * `imageDataUrl` must be a base64 data URL, never a remote https:// URL — Groq
 * will fetch whatever it is given, and accepting a URL here would turn this
 * into an SSRF proxy. The route enforces that; this function trusts its caller.
 *
 * The model is a parameter rather than read from an Env because no module in
 * this Worker imports Env — see the same convention in chat.ts.
 */
export async function readPlate(
  apiKey: string,
  imageDataUrl: string,
  signal: AbortSignal,
  model: string = DEFAULT_GROQ_VISION_MODEL,
): Promise<PlateReading> {
  const body: Record<string, unknown> = {
    model,
    // Transcription, not composition. Sampling only invents characters that
    // are not on the plate.
    temperature: 0,
    max_completion_tokens: 400,
    response_format: { type: 'json_schema', json_schema: PLATE_SCHEMA },
    messages: [
      {
        // No system message: Groq's vision documentation only ever shows image
        // content parts on a user turn, and everything here fits in one turn.
        role: 'user',
        content: [
          { type: 'text', text: PLATE_PROMPT },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
  };

  // Qwen 3.x are reasoning models whose default reasoning_format is 'raw',
  // which wraps the chain of thought in <think> tags *inside* content — the
  // JSON parse below then fails on a response that was actually correct. This
  // is the same class of bug chat.ts documents for gpt-oss's harmony parser.
  // 'parsed' routes it to message.reasoning, which this module ignores.
  //
  // 'none' effort skips the thinking altogether. Reading eleven characters off
  // a sticker does not need it, and it roughly halves the round trip.
  if (model.startsWith('qwen/')) {
    body.reasoning_format = 'parsed';
    body.reasoning_effort = 'none';
  }

  const upstream = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    throw new Error(
      `Groq request failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`,
    );
  }

  const result = (await upstream.json()) as GroqCompletion;
  if (result.error) throw new Error(result.error.message ?? 'Groq reported an error');

  const content = result.choices?.[0]?.message?.content;
  if (!content) throw new Error('Groq returned no content');

  return normalise(parseLoose(content));
}

/**
 * Parses the model's reply, tolerating the wrappers a chat model adds.
 *
 * Belt and braces on top of json_schema, because that guarantee evaporates the
 * moment GROQ_VISION_MODEL is pointed at a model that only supports
 * json_object — which is a config change away, not a code change away.
 */
function parseLoose(raw: string): RawReading {
  const attempts = [
    (s: string) => s,
    // ```json ... ``` fence
    (s: string) => s.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''),
    // reasoning that leaked into content despite reasoning_format
    (s: string) => s.replace(/<think>[\s\S]*?<\/think>/gi, ''),
    // prose either side of the object
    (s: string) => {
      const start = s.indexOf('{');
      const end = s.lastIndexOf('}');
      return start !== -1 && end > start ? s.slice(start, end + 1) : s;
    },
  ];

  for (const clean of attempts) {
    try {
      const parsed = JSON.parse(clean(raw).trim()) as RawReading;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // try the next shape
    }
  }

  throw new Error('Could not read a model number from that photo');
}

/** Trimmed string, or null for anything else (including a non-string). */
function cleanField(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Flattens the model's reply into the candidate list the client ranks.
 *
 * Deduplication is case-insensitive but order-preserving: the model's own
 * ordering is its confidence ordering, and rankModelCandidates keeps the best
 * score per model anyway, so nothing is gained by re-sorting here.
 */
function normalise(parsed: RawReading): PlateReading {
  const alternates = Array.isArray(parsed.alternates) ? parsed.alternates : [];

  const seen = new Set<string>();
  const candidates: string[] = [];

  for (const value of [parsed.model, ...alternates]) {
    const candidate = cleanField(value);
    if (!candidate) continue;
    if (candidate.length < MIN_CANDIDATE_LENGTH || candidate.length > MAX_CANDIDATE_LENGTH) {
      continue;
    }

    const key = candidate.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);

    if (candidates.length === 1 + MAX_ALTERNATES) break;
  }

  return {
    candidates,
    brand: cleanField(parsed.brand),
    serial: cleanField(parsed.serial),
  };
}
