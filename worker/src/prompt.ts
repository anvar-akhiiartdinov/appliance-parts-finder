// The chat assistant's system prompt, built server-side from the database.
//
// It used to be assembled in the browser (ChatWidget.tsx) and sent as a
// `system` message, which let any client replace it. Now the client sends only
// which model/diagram/callout is on screen, and the context below is read from
// Postgres. The wording is unchanged from the widget's version: the widget's
// search loop depends on the bare-JSON instruction.

import type { PartRow } from './db';

export interface PromptContext {
  model: { brand: string; model_number: string } | null;
  diagram: { page_name: string; parts: PartRow[] } | null;
  callout: PartRow | null;
}

export function buildSystemPrompt({ model, diagram, callout }: PromptContext, webSearch = true): string {
  let context = 'The user has not selected a model yet.';

  if (model) {
    context = `Current model: ${model.brand} ${model.model_number}.`;
    if (diagram) {
      context += ` Viewing diagram "${diagram.page_name}" with these parts:\n`;
      // part_number is already the current number (fetchParts resolves
      // supersession). The superseded number is appended too because it is the
      // one stamped on the part the user is holding, so it is what they type.
      context += diagram.parts
        .map((p) => {
          const replaced = p.replaced_part_number ? `, replaces discontinued ${p.replaced_part_number}` : '';
          return `#${p.callout_number}: ${p.title ?? 'unknown'} (part ${p.part_number ?? 'n/a'}${replaced}, $${p.price ?? '?'}, ${p.availability_status ?? 'unknown status'})`;
        })
        .join('\n');
    } else {
      context += ' No diagram selected yet.';
    }
    if (callout) {
      const partNumber = callout.part_number ? ` (part ${callout.part_number})` : '';
      context += `\nThe user just selected callout #${callout.callout_number}: ${callout.title ?? 'unknown part'}${partNumber}.`;
      if (callout.replaced_part_number) {
        context += ` That part number replaces ${callout.replaced_part_number}, which is the number printed on the old part and in older parts lists — a question about ${callout.replaced_part_number} is a question about ${callout.part_number}.`;
      }
    }
  }

  const search = webSearch ? SEARCH_INSTRUCTIONS : NO_SEARCH;
  return `You are a helpful assistant embedded in an appliance parts dashboard. Help the user identify appliance parts, understand diagrams, and answer general appliance-repair questions. Be concise. You only know about the parts listed below for the diagram currently on screen.

${search}

Some parts below read "replaces discontinued <number>". The part number given first is the current one and the only one worth ordering; the discontinued number is there because it is what is stamped on the old part and printed in older parts lists. Answer with the current number, mention the discontinued one when it helps the user match what they are holding${webSearch ? ', and search on the current number' : ''}. If such a part also shows an unknown status, the price shown is the discontinued part's last known price rather than the replacement's — say so if you quote it.

${context}`;
}

const NO_SEARCH = 'Web search is not available here: answer from the parts listed below, and say so when a question needs information you do not have.';

const SEARCH_INSTRUCTIONS = `You can search the web for things you don't know from context — e.g. current pricing, whether a part is discontinued, or where to buy a part that's listed as unavailable/NLA here. To search, reply with ONLY this JSON and nothing else, no other text before or after, and no markdown code fence / backticks around it:
{"search": "<query>"}
You'll be given the results afterward to answer from. Only search when you actually need current/external information; answer directly from the context above when you can.

When you answer using search results, always list each source as its own line with, if available in the results: the store/site name, the price, the availability/stock status, and the URL. Never name a store without also giving its URL — if a result has no URL, price, or availability info, say so instead of omitting it silently. For a discontinued part showing only a last known price, search for the current price.`;
