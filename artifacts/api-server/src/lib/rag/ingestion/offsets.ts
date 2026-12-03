/**
 * Exact character offsets for chunks.
 *
 * Chunkers return trimmed passages, and a chunker may merge short sections, so
 * a chunk is not guaranteed to appear verbatim in the source text. When it
 * does, the offset range is exact and can be cited in the UI. When it does
 * not, the offsets stay `undefined` rather than pointing at the wrong text.
 *
 * Overlapping chunks are supported: the search cursor only advances by one
 * character past the previous start, so a later chunk that begins inside the
 * previous chunk can still be located.
 */

export interface ChunkOffset {
  startOffset?: number;
  endOffset?: number;
}

export function locateChunkOffsets(
  text: string,
  chunks: Array<{ content: string }>,
): ChunkOffset[] {
  if (!text || chunks.length === 0) {
    return chunks.map(() => ({}));
  }

  let cursor = 0;
  return chunks.map((chunk) => {
    const needle = chunk.content;
    if (!needle) return {};

    let start = text.indexOf(needle, cursor);
    if (start === -1) {
      // A merged or reordered chunk can appear earlier than the cursor.
      start = text.indexOf(needle);
    }
    if (start === -1) {
      // Whitespace-only differences (for example a merged section joined with
      // a newline) are not exact matches; do not invent an offset range.
      return {};
    }

    const end = start + needle.length;
    cursor = start + 1;
    return { startOffset: start, endOffset: end };
  });
}

/** Human-readable 0-based character range, for citation footers. */
export function formatCharacterRange(
  startOffset?: number,
  endOffset?: number,
): string | undefined {
  if (
    typeof startOffset !== "number" ||
    typeof endOffset !== "number" ||
    startOffset < 0 ||
    endOffset <= startOffset
  ) {
    return undefined;
  }
  return `${startOffset}–${endOffset}`;
}
