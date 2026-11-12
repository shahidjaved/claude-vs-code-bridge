/** Converts hover markdown into compact plain text: keeps code-block contents,
 *  drops fences, links, emphasis markers, horizontal rules and HTML tags. */
export function markdownToPlain(md: string): string {
  const lines = md
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n');
  const out: string[] = [];
  let inFence = false;
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      out.push(raw.trimEnd());
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) continue;
    // Odd-indexed parts are inline code spans and are kept verbatim.
    const parts = raw.split(/`([^`]+)`/);
    let line = parts
      .map((part, i) =>
        i % 2 === 1
          ? part
          : part
              .replace(/<\/?[a-zA-Z][^>]*>/g, '')
              .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
              .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
              .replace(/(?<![A-Za-z0-9_*])\*(?=\S)([^*]+?)(?<=\S)\*(?![A-Za-z0-9_*])/g, '$1')
              .replace(/(?<![A-Za-z0-9_])_(?=\S)([^_]+?)(?<=\S)_(?![A-Za-z0-9_])/g, '$1')
              .replace(/\\([\\`*_{}[\]()#+\-.!|<>])/g, '$1')
              .replace(/&nbsp;/g, ' ')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&amp;/g, '&'),
      )
      .join('');
    line = line.replace(/^#{1,6}\s+/, '').trimEnd();
    out.push(line);
  }
  // Collapse runs of blank lines.
  const collapsed: string[] = [];
  for (const l of out) {
    if (l.trim() === '' && (collapsed.length === 0 || collapsed[collapsed.length - 1].trim() === '')) continue;
    collapsed.push(l);
  }
  while (collapsed.length && collapsed[collapsed.length - 1].trim() === '') collapsed.pop();
  return collapsed.join('\n');
}
