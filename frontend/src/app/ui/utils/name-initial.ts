const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

/** First visible character of a name, uppercased. Keeps emoji and accents whole. */
export function nameInitial(name = ''): string {
  const first = graphemes.segment(name.trim()).containing(0);
  return first?.segment.toUpperCase() ?? '?';
}
