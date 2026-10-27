export interface AIResponseBlock { kind: 'text' | 'code'; text: string; language?: string }

export function parseAIResponse(text: string): AIResponseBlock[] {
  const blocks: AIResponseBlock[] = [];
  const opening = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n/gm;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = opening.exec(text))) {
    const marker = match[1];
    if (marker[0] === '`' && match[2].includes('`')) continue;
    const closing = /^ {0,3}(`{3,}|~{3,})[\t ]*\r?$/gm;
    closing.lastIndex = opening.lastIndex;
    let end: RegExpExecArray | null;
    do { end = closing.exec(text); } while (end && (end[1][0] !== marker[0] || end[1].length < marker.length));
    if (!end) break;
    if (match.index > cursor) blocks.push({ kind: 'text', text: text.slice(cursor, match.index) });
    blocks.push({ kind: 'code', text: text.slice(opening.lastIndex, end.index).replace(/\r?\n$/, '').replace(/\r\n/g, '\n'), language: match[2].trim().toLowerCase() });
    cursor = closing.lastIndex + (text[closing.lastIndex] === '\n' ? 1 : 0);
    opening.lastIndex = cursor;
  }
  if (cursor < text.length) blocks.push({ kind: 'text', text: text.slice(cursor) });
  return blocks;
}

export function canDraftAIBlock(block: AIResponseBlock): boolean {
  return block.kind === 'code' && !!block.text.trim() && ['', 'sh', 'bash', 'shell', 'zsh', 'ksh', 'fish'].includes(block.language ?? '');
}
