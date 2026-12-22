import type { ReactNode } from 'react';

/**
 * The small slice of Markdown the chat model actually emits, rendered to React
 * elements.
 *
 * Deliberately not a general Markdown library and deliberately not
 * dangerouslySetInnerHTML: bubbles carry web-search results, i.e. third-party
 * text, so building elements directly is what keeps markup in that text inert.
 */

const CODE = /^`([^`]+)`/;
const BOLD = /^\*\*(?=\S)([\s\S]*?\S)\*\*/;
/**
 * Emphasis must open on a non-space, so prose like `a * b * c` stays literal
 * rather than turning the span between two loose asterisks into italics.
 */
const STAR_ITALIC = /^\*(?=\S)([^*\n]*?\S)\*/;
/**
 * Underscore emphasis additionally may not sit inside a word: part numbers and
 * identifiers such as `snake_case_name` would otherwise render as
 * `snake<em>case</em>name`. Mirrors CommonMark's intraword rule.
 */
const UNDERSCORE_ITALIC = /^_(?=\S)([^_\n]*?\S)_(?![A-Za-z0-9])/;
const WORD_CHAR = /[A-Za-z0-9]/;
const MD_LINK = /^\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/;
const BARE_URL = /^https?:\/\/[^\s<>]+/;

/** Trailing punctuation belongs to the sentence, not to a bare URL. */
const URL_TAIL = /[).,;:!?]+$/;

function link(href: string, label: string, key: number): ReactNode {
  return (
    <a
      key={key}
      href={href}
      title={href === label ? undefined : href}
      target="_blank"
      rel="noopener noreferrer"
      className="chat-link"
    >
      {label}
    </a>
  );
}

/**
 * Bare URLs are shown as their host, not in full.
 *
 * The chat panel is ~270px of usable width and source tables put a URL in its
 * own column; printed in full, a store URL wraps to one or two characters per
 * line and turns a two-row table into a screenful. The host is what identifies
 * the store anyway, and the full URL stays in href and title.
 */
function shortenUrl(url: string): string {
  try {
    const { host, pathname, search } = new URL(url);
    return pathname === '/' && !search ? host : `${host}/…`;
  } catch {
    return url;
  }
}

/** Inline spans: code, links, bold, italic. Bold and italic nest. */
function inline(text: string, keyPrefix = 'i'): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = '';
  let key = 0;
  let rest = text;
  /** Last character consumed, for the intraword-underscore check. */
  let prev = '';

  const flush = () => {
    if (buffer) {
      nodes.push(buffer);
      buffer = '';
    }
  };

  while (rest) {
    let m: RegExpExecArray | null;

    if ((m = CODE.exec(rest))) {
      flush();
      nodes.push(<code key={`${keyPrefix}${key++}`}>{m[1]}</code>);
    } else if ((m = MD_LINK.exec(rest))) {
      flush();
      nodes.push(link(m[2], m[1] || m[2], key++));
    } else if ((m = BARE_URL.exec(rest))) {
      flush();
      const tail = m[0].match(URL_TAIL)?.[0] ?? '';
      const url = tail ? m[0].slice(0, -tail.length) : m[0];
      nodes.push(link(url, shortenUrl(url), key++));
      if (tail) buffer += tail;
    } else if ((m = BOLD.exec(rest))) {
      flush();
      nodes.push(<strong key={`${keyPrefix}${key++}`}>{inline(m[1], `${keyPrefix}b`)}</strong>);
    } else if (
      (m = STAR_ITALIC.exec(rest)) ||
      (!WORD_CHAR.test(prev) && (m = UNDERSCORE_ITALIC.exec(rest)))
    ) {
      flush();
      nodes.push(<em key={`${keyPrefix}${key++}`}>{inline(m[1], `${keyPrefix}e`)}</em>);
    } else {
      buffer += rest[0];
      prev = rest[0];
      rest = rest.slice(1);
      continue;
    }

    prev = m[0][m[0].length - 1];
    rest = rest.slice(m[0].length);
  }

  flush();
  return nodes;
}

function cells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

/** `|---|:--:|` — the row that turns the line above it into a table header. */
function isTableDivider(line: string): boolean {
  return /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes('-');
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*\d+[.)]\s+(.*)$/;

export function renderMarkdown(text: string): ReactNode {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let key = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(
      <p key={`p${key++}`} className="chat-p">
        {inline(paragraph.join('\n'), `p${key}`)}
      </p>,
    );
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Table: a pipe row immediately followed by a divider row.
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      flushParagraph();
      const header = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(cells(lines[i]));
        i++;
      }
      i--;
      blocks.push(
        // The chat panel is only ~340px wide, so a four-column table has to be
        // allowed to scroll rather than force the bubble wider than the panel.
        <div key={`t${key++}`} className="chat-table-wrap">
          <table className="chat-table">
            <thead>
              <tr>
                {header.map((h, n) => (
                  <th key={n}>{inline(h, `h${key}${n}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n}>
                  {header.map((_, c) => (
                    <td key={c}>{inline(r[c] ?? '', `c${key}${n}${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push(
        <div key={`h${key++}`} className="chat-heading">
          {inline(heading[2], `hh${key}`)}
        </div>,
      );
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      flushParagraph();
      const items: ReactNode[] = [];
      const isOrdered = Boolean(ordered);
      while (i < lines.length) {
        const b = BULLET.exec(lines[i]);
        const o = ORDERED.exec(lines[i]);
        if (!b && !o) break;
        items.push(<li key={items.length}>{inline((b ?? o)![1], `l${key}${items.length}`)}</li>);
        i++;
      }
      i--;
      blocks.push(
        isOrdered ? (
          <ol key={`o${key++}`} className="chat-list">{items}</ol>
        ) : (
          <ul key={`u${key++}`} className="chat-list">{items}</ul>
        ),
      );
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    paragraph.push(line);
  }

  flushParagraph();
  return blocks;
}
