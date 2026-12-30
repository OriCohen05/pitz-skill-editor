const Marks = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u200e\u200f]/;

function fold(text) {
  const lower = text.toLowerCase();
  if (lower.length === text.length && !Marks.test(text)) return { folded: lower, positions: null };
  const positions = [];
  let folded = '';
  for (let index = 0; index < text.length; index += 1) {
    if (Marks.test(text[index])) continue;
    const character = text[index].toLowerCase();
    folded += character.length === 1 ? character : text[index];
    positions.push(index);
  }
  positions.push(text.length);
  return { folded, positions };
}

export function findMatches(text, query) {
  const needle = fold(query).folded;
  if (needle === '') return [];
  const { folded, positions } = fold(text);
  const matches = [];
  let index = folded.indexOf(needle);
  while (index !== -1) {
    const end = index + needle.length;
    matches.push(
      positions ? { start: positions[index], end: positions[end] } : { start: index, end },
    );
    index = folded.indexOf(needle, end);
  }
  return matches;
}
