const HunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const MaxWordCells = 1_000_000;
const MinSharedRatio = 0.3;
const FoldContext = 3;

function withoutCarriageReturn(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

export function parsePatch(patch) {
  const rows = [];
  const removed = [];
  const added = [];
  let left = 0;
  let right = 0;
  let isInHunk = false;
  const flush = () => {
    const count = Math.max(removed.length, added.length);
    for (let index = 0; index < count; index += 1) {
      rows.push({
        type: 'change',
        left: removed[index] ?? null,
        right: added[index] ?? null,
      });
    }
    removed.length = 0;
    added.length = 0;
  };
  for (const line of patch.split('\n')) {
    const header = !isInHunk || line.startsWith('@@') ? line.match(HunkHeader) : null;
    if (header) {
      flush();
      isInHunk = true;
      left = Number(header[1]);
      right = Number(header[2]);
      continue;
    }
    if (!isInHunk || line === '') continue;
    const text = withoutCarriageReturn(line.slice(1));
    if (line[0] === '-') {
      if (added.length > 0) flush();
      removed.push({ number: left, text });
      left += 1;
    } else if (line[0] === '+') {
      added.push({ number: right, text });
      right += 1;
    } else if (line[0] === ' ') {
      flush();
      rows.push({
        type: 'same',
        left: { number: left, text },
        right: { number: right, text },
      });
      left += 1;
      right += 1;
    }
  }
  flush();
  return {
    rows,
    isBinary: !isInHunk && /^(?:Binary files .* differ|GIT binary patch)$/m.test(patch),
  };
}

export function buildAddedRows(text) {
  if (text === '') return [];
  const lines = text.replace(/\n$/, '').split('\n');
  return lines.map((line, index) => ({
    type: 'change',
    left: null,
    right: { number: index + 1, text: line },
  }));
}

export function isOnlyLineEndings(rows) {
  const changed = rows.filter(({ type }) => type === 'change');
  return changed.length > 0 && changed.every(({ left, right }) => left?.text === right?.text);
}

export function foldRows(rows) {
  const parts = [];
  let start = 0;
  while (start < rows.length) {
    let end = start;
    while (end < rows.length && rows[end].type === rows[start].type) end += 1;
    if (rows[start].type === 'same') {
      const head = start === 0 ? 0 : FoldContext;
      const tail = end === rows.length ? 0 : FoldContext;
      if (end - start > head + tail + 1) {
        parts.push({ isFolded: false, rows: rows.slice(start, start + head) });
        parts.push({ isFolded: true, rows: rows.slice(start + head, end - tail) });
        parts.push({ isFolded: false, rows: rows.slice(end - tail, end) });
      } else {
        parts.push({ isFolded: false, rows: rows.slice(start, end) });
      }
    } else {
      parts.push({ isFolded: false, rows: rows.slice(start, end) });
    }
    start = end;
  }
  return parts.filter((part) => part.rows.length > 0);
}

function splitWords(text) {
  return text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? [];
}

function markShared(before, after) {
  const width = after.length + 1;
  const lengths = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] =
        before[i] === after[j]
          ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
  }
  const shared = [new Set(), new Set()];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      shared[0].add(i);
      shared[1].add(j);
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return shared;
}

function joinParts(words, isShared) {
  const parts = [];
  for (const [index, text] of words.entries()) {
    const isChanged = !isShared(index);
    if (parts.at(-1)?.isChanged === isChanged) parts.at(-1).text += text;
    else parts.push({ text, isChanged });
  }
  return parts;
}

export function diffWords(before, after) {
  const words = [splitWords(before), splitWords(after)];
  const shortest = Math.min(words[0].length, words[1].length);
  let head = 0;
  while (head < shortest && words[0][head] === words[1][head]) head += 1;
  let tail = 0;
  while (tail < shortest - head && words[0].at(-1 - tail) === words[1].at(-1 - tail)) tail += 1;
  const middles = words.map((list) => list.slice(head, list.length - tail));
  const shared =
    middles[0].length * middles[1].length > MaxWordCells
      ? [new Set(), new Set()]
      : markShared(...middles);
  const sides = words.map((list, side) =>
    joinParts(
      list,
      (index) => index < head || index >= list.length - tail || shared[side].has(index - head),
    ),
  );
  const sharedLength = sides[0]
    .filter(({ isChanged }) => !isChanged)
    .reduce((sum, { text }) => sum + text.trim().length, 0);
  if (sharedLength < MinSharedRatio * Math.max(before.length, after.length)) {
    return [[{ text: before, isChanged: false }], [{ text: after, isChanged: false }]];
  }
  return sides;
}
