/**
 * Splits cleaned blocks of text into chapters: finds headings ("CHAPTER I",
 * "Book Two", a bare "IV.", "PREFACE"), drops tables of contents and lists of
 * illustrations, and decides what to do with the text before the first heading.
 */

import type { Chapter } from '../book/types';

/** A block is the trimmed, non-empty lines between two blank lines. */
export type Block = string[];

const KEYWORDS = [
  'chapter|book|part|act|scene|volume|letter|stave|section',
  'chapitre|livre|partie|tome|acte|scène', // French
  'kapitel|buch|teil|akt|aufzug|szene|auftritt', // German
  'capítulo|capitulo|libro|parte|acto|escena', // Spanish
  'capitolo|atto|scena', // Italian
  'hoofdstuk|boek|deel', // Dutch
].join('|');
const KEYWORD_LINE = new RegExp(`^(${KEYWORDS})\\s+(.+)$`, 'iu');
const NUMBER_WORDS = new Set(
  (
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen ' +
    'sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety ' +
    'hundred first second third fourth fifth sixth seventh eighth ninth tenth last final ' +
    'premier première deuxième troisième quatrième cinquième sixième septième huitième neuvième dixième ' +
    'onzième douzième dernier dernière ' +
    'erstes zweites drittes viertes fünftes erster zweiter dritter vierter fünfter ' +
    'primero primera segundo segunda tercero tercera primo prima terzo terza'
  ).split(' '),
);
const ROMAN = /^(?=[IVXLCDM])M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/u;
const ROMAN_VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
/** "PREFACE", "Translator's Preface", "FIRST EPILOGUE", "Introduction." */
const SECTION_LINE =
  /^((?:(?:the|an?|author[’']?s|translator[’']?s|editor[’']?s|first|second|third|short)\s+)?(?:preface|introduction|foreword|prologue|epilogue|afterword|dedication))[.:]?$/iu;
/** "CONTENTS", "Table of Contents:", "ILLUSTRATIONS", "List of Illustrations.", "TABLE DES MATIÈRES". */
const LIST_LINE =
  /^(?:(?:table of )?contents|(?:list of )?illustrations|table des matières|sommaire|inhalt|inhaltsverzeichnis|índice|indice|inhoud)[.:]?$/iu;
/** A line that ends in a page number after a run of spaces: "Preface          vii". */
const PAGE_NUMBER_LINE = /\S\s{2,}(?:\d{1,4}|[ivxlc]{1,7})\.?$/iu;
const END_LINE = /^(?:the end|finis)\.?$/iu;
const SEPARATOR = /[.:]|—|–|--|\s-\s/u;

/** Longest line that can belong to a heading, subtitle or contents entry. */
const SHORT_LINE = 70;
/** A heading with an inline subtitle is never longer than this. */
const LONG_SUBTITLE = 80;
/** Prose paragraphs needed before the text ahead of the first heading is kept. */
const PRELUDE_PROSE_PARAGRAPHS = 3;
const PROSE_WORDS = 8;
/** A prose block has at least one line this wide. */
const PROSE_LINE = 55;
/** "THE END" only ends the book when less than this share of the text follows it. */
const END_TAIL_SHARE = 0.15;
/** …and when it holds fewer words of prose than this (a few pages). */
const END_TAIL_PROSE_WORDS = 1000;
/** A heading followed by this many words before the next heading starts the text: list entries are short. */
const TEXT_AFTER_HEADING_WORDS = 100;
/**
 * A list that would remove more than this share of the book and more than
 * `MAX_LIST_WORDS` words is not a list. The longest in 30 sample books is
 * about 800 words and under 1% of its book.
 */
const MAX_LIST_SHARE = 0.1;
const MAX_LIST_WORDS = 2000;
/** An all-caps line used as a heading (the fallback for collections of tales). */
const CAPS_HEADING_MAX = 60;
const MIN_CAPS_CHAPTERS = 3;

function romanValue(roman: string): number {
  let total = 0;
  for (let i = 0; i < roman.length; i++) {
    const value = ROMAN_VALUES[roman[i]];
    const next = ROMAN_VALUES[roman[i + 1]] ?? 0;
    total += value < next ? -value : value;
  }
  return total;
}

function isNumeral(label: string): boolean {
  const text = label.trim().replace(/^the\s+/iu, '');
  if (/^\d{1,4}$/u.test(text)) return true;
  if (/^[ivxlcdm]+$/iu.test(text)) return ROMAN.test(text.toUpperCase());
  const words = text.toLowerCase().split(/[\s-]+/u);
  return words.length <= 3 && words.every((word) => NUMBER_WORDS.has(word));
}

const isAllCaps = (text: string): boolean => /\p{L}/u.test(text) && text === text.toUpperCase();

/**
 * What kind of heading a line is. Headings of one kind are siblings; a heading
 * of another kind that follows an empty one is its child ("PART I" then "CHAPTER I").
 */
export type HeadingKind = string;

export interface ParsedHeading {
  /** "CHAPTER I", as printed but without trailing punctuation. */
  label: string;
  /** Subtitle written on the same line, or an empty string. */
  after: string;
  /** The keyword in lower case ("chapter"), or a bare form: "roman", "roman-titled", "dash", "bracket", "section". */
  kind: HeadingKind;
  /** For bare numbered forms only: the number, which must follow the previous one of its kind. */
  number?: number;
}

/** Reads one line as a heading, or returns null when it is not one. */
export function parseHeading(line: string): ParsedHeading | null {
  const text = line.trim();

  const bare = /^([IVXLCDM]+)\.?$/u.exec(text);
  if (bare !== null) {
    return ROMAN.test(bare[1]) ? { label: bare[1], after: '', kind: 'roman', number: romanValue(bare[1]) } : null;
  }

  // "I. A SCANDAL IN BOHEMIA": only with an all-caps title, so a sentence after "I." is not taken.
  const titled = /^([IVXLCDM]+)\.\s+(\S.*)$/u.exec(text);
  if (titled !== null) {
    if (!ROMAN.test(titled[1]) || !isAllCaps(titled[2]) || titled[2].length > LONG_SUBTITLE) return null;
    return { label: titled[1], after: titled[2], kind: 'roman-titled', number: romanValue(titled[1]) };
  }

  // "— I —", "— 2 —"
  const dashed = /^[—–-]+\s*([IVXLCDM]+|\d{1,3})\s*[—–-]+$/u.exec(text);
  if (dashed !== null) {
    const value = /^\d/u.test(dashed[1]) ? Number(dashed[1]) : ROMAN.test(dashed[1]) ? romanValue(dashed[1]) : 0;
    return value > 0 ? { label: dashed[1], after: '', kind: 'dash', number: value } : null;
  }

  // "[ 1 ]", as Ulysses numbers its episodes
  const bracketed = /^\[\s*(\d{1,3})\s*\]$/u.exec(text);
  if (bracketed !== null) {
    return { label: bracketed[1], after: '', kind: 'bracket', number: Number(bracketed[1]) };
  }

  const section = SECTION_LINE.exec(text);
  if (section !== null) return { label: section[1], after: '', kind: 'section' };

  const keyword = KEYWORD_LINE.exec(text);
  if (keyword === null) return null;
  const rest = keyword[2];
  const cut = SEPARATOR.exec(rest);
  let label = (cut === null ? rest : rest.slice(0, cut.index)).trim();
  let after = cut === null ? '' : rest.slice(cut.index).replace(/^[\s.:—–-]+/u, '').trim();
  // "Chapitre I Monsieur Myriel": a figure or Roman numeral, then the title after a space.
  const spaced = /^(\d{1,4}|[IVXLCDM]+)\s+(\S.*)$/u.exec(label);
  if (!isNumeral(label) && spaced !== null && isNumeral(spaced[1])) {
    label = spaced[1];
    after = [spaced[2], after].filter(Boolean).join(': ');
  }
  if (!isNumeral(label) || after.length > LONG_SUBTITLE) return null;
  return { label: `${keyword[1]} ${label}`, after, kind: keyword[1].toLowerCase() };
}

function headingOfBlock(block: Block): ParsedHeading | null {
  if (block.length > 3 || block.slice(1).some((line) => line.length > SHORT_LINE)) return null;
  return parseHeading(block[0]);
}

/**
 * A block of running text, not a heading or a list of page numbers: a few
 * words and a sentence mark, with either a line as wide as a wrapped
 * paragraph's or a line that carries a sentence on from the one before (it
 * starts with a small letter, which list entries do not). Gutenberg wraps most
 * books at about 70 characters, but some (A Christmas Carol) at 50.
 */
function isProse(block: Block | undefined): boolean {
  if (block === undefined || parseHeading(block[0]) !== null) return false;
  if (block.every((line) => PAGE_NUMBER_LINE.test(line))) return false;
  const text = block.join(' ');
  if (wordCount(text) < PROSE_WORDS || !/[.!?…;]/u.test(text)) return false;
  return block.some((line) => line.length >= PROSE_LINE) || block.slice(1).some((line) => /^\p{Ll}/u.test(line));
}

/** True for a short block with no sentence ending, which reads as a chapter's title. */
function isSubtitle(block: Block): boolean {
  if (block.length > 2 || block.some((line) => line.length > SHORT_LINE)) return false;
  if (headingOfBlock(block) !== null) return false;
  const text = block.join(' ');
  return !/[.,;:?!"'”’)]$/u.test(text) || isAllCaps(text);
}

/** A title on a line of its own in capitals ("THE GOLDEN BIRD"), followed by prose. */
function isCapsHeading(block: Block, next: Block | undefined): boolean {
  if (block.length !== 1 || !isProse(next)) return false;
  const line = block[0];
  return line.length <= CAPS_HEADING_MAX && isAllCaps(line) && /\p{L}{2}/u.test(line) && !/[,;:?!]$/u.test(line);
}

/** A list entry or title, compared without case, spacing, dot leaders or a page number. */
const normalise = (line: string): string =>
  line
    .replace(/(?:\s*\.){2,}\s*(?:\d{1,4}|[ivxlc]{1,7})?$|\s{2,}(?:\d{1,4}|[ivxlc]{1,7})\.?$/iu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toUpperCase();

/**
 * True when the heading at `at` opens text rather than sitting in a list:
 * before the next heading comes prose, or at least `TEXT_AFTER_HEADING_WORDS`
 * words. Short blocks may come first (an epigraph, a letter's address and
 * date), and verse counts by its length. A list never has prose between two
 * entries: prose ends it.
 */
function textFollows(blocks: Block[], at: number): boolean {
  let words = 0;
  for (let i = at + 1; i < blocks.length && words < TEXT_AFTER_HEADING_WORDS; i++) {
    if (headingOfBlock(blocks[i]) !== null || LIST_LINE.test(blocks[i][0])) break;
    if (isProse(blocks[i])) return true;
    words += wordCount(blocks[i].join(' '));
  }
  return words >= TEXT_AFTER_HEADING_WORDS;
}

/**
 * Removes one list that starts at `start` (a "CONTENTS" or "ILLUSTRATIONS"
 * block) and the short entries after it. The list ends at prose, at a line
 * that repeats one of its entries, or at a heading it already listed that text
 * follows (see `textFollows`): that is where the text really starts. Headings
 * right before that point open the text too and are kept. Nothing is removed
 * unless at least three entries follow, nor when no sign of where the text
 * starts was found (the list would run to the end, or be far too long).
 *
 * @param titles Entries of earlier contents lists, which also mark where the text
 *   starts; receives this list's entries that are not headings ("Kaa’s Hunting"),
 *   normalised, so the text can use them as chapter titles.
 * @returns The blocks without the list, or null when the list is not one.
 */
function dropList(blocks: Block[], start: number, titles: Set<string>): Block[] | null {
  if (blocks[start].some((line) => line.length > SHORT_LINE)) return null;
  const seenHeadings = new Set<string>();
  const entryTitles = new Set<string>();
  const note = (line: string) => {
    const heading = parseHeading(line);
    if (heading !== null) seenHeadings.add(heading.label.toUpperCase());
    else entryTitles.add(normalise(line));
  };
  blocks[start].slice(1).forEach(note);
  let entries = blocks[start].length - 1;
  let end = start + 1;
  for (; end < blocks.length; end++) {
    const block = blocks[end];
    if (LIST_LINE.test(block[0])) break; // the next list starts here
    const first = parseHeading(block[0]);
    const named = block.length === 1 && (entryTitles.has(normalise(block[0])) || titles.has(normalise(block[0])));
    const atText =
      named || (first !== null ? seenHeadings.has(first.label.toUpperCase()) && textFollows(blocks, end) : isProse(block));
    if (atText) {
      // A heading of another kind just before ("PART I" before "CHAPTER I") opens the text too,
      // and so may one above that of yet another kind. Entries of a list brought back this way
      // are headings with no text, which are dropped later.
      let below = first?.kind ?? null;
      while (end - 1 > start) {
        const above = headingOfBlock(blocks[end - 1]);
        if (above === null || above.kind === below) break;
        end--;
        entries -= blocks[end].length;
        below = above.kind;
      }
      break;
    }
    block.forEach(note);
    entries += block.length;
  }
  // No sign of where the text starts: a list near the front that runs to the end, or one far larger
  // than lists are. Keeping it costs a page of clutter; removing it could cost the book.
  const removed = blocks.slice(start, end);
  const ranToEnd = end === blocks.length && start < blocks.length / 2;
  const tooBig = size(removed) > MAX_LIST_SHARE * size(blocks) && wordCount(removed.flat().join(' ')) > MAX_LIST_WORDS;
  if (entries < 3 || ranToEnd || tooBig) return null;
  if (!/illustrations/iu.test(blocks[start][0])) for (const title of entryTitles) titles.add(title);
  return [...blocks.slice(0, start), ...blocks.slice(end)];
}

/**
 * Removes every table of contents and list of illustrations, collecting the
 * contents' entries into `titles`.
 *
 * @returns The blocks, and the index in them where the first removed list was:
 *   only text after it can use the entries as titles (a title page before it repeats them too).
 */
function dropLists(blocks: Block[], titles: Set<string>): { items: Block[]; titlesFrom: number } {
  let items = blocks;
  let from = 0;
  let titlesFrom = Number.POSITIVE_INFINITY;
  for (;;) {
    const start = items.findIndex((block, i) => i >= from && LIST_LINE.test(block[0]));
    if (start < 0) return { items, titlesFrom };
    const dropped = dropList(items, start, titles);
    if (dropped !== null) {
      items = dropped;
      titlesFrom = Math.min(titlesFrom, start);
    }
    from = start + 1;
  }
}

/** Removes blocks in which every line ends in a page number: contents with no "CONTENTS" line. */
function dropPageListings(blocks: Block[]): Block[] {
  return blocks.filter((block) => !block.every((line) => PAGE_NUMBER_LINE.test(line)));
}

/**
 * Cuts the book at its last "THE END" when only a little follows it
 * (advertisements, a colophon). What follows is kept when it holds pages of
 * prose: a volume can hold a second work after the first one's "THE END"
 * (Walden, then "On the Duty of Civil Disobedience").
 */
function cutAtEnd(blocks: Block[]): Block[] {
  let index = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].length === 1 && END_LINE.test(blocks[i][0])) {
      index = i;
      break;
    }
  }
  if (index < 0) return blocks;
  const tail = blocks.slice(index + 1);
  const tailProse = tail.filter((block) => isProse(block)).reduce((sum, block) => sum + wordCount(block.join(' ')), 0);
  return size(tail) < END_TAIL_SHARE * size(blocks) && tailProse < END_TAIL_PROSE_WORDS ? blocks.slice(0, index) : blocks;
}

/** Joins wrapped lines with one space; a line ending in a hyphen is joined without one. */
export function joinLines(lines: readonly string[]): string {
  let out = '';
  for (const raw of lines) {
    const line = raw.replace(/\s+/gu, ' ').trim();
    if (line === '') continue;
    if (out === '') out = line;
    else out += /\S-$/u.test(out) ? line : ` ${line}`;
  }
  return out;
}

const hasContent = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);
const wordCount = (text: string): number => text.split(/\s+/u).length;
/** Characters in the blocks, for comparing parts of a book. */
const size = (blocks: readonly Block[]): number => blocks.reduce((sum, block) => sum + block.join(' ').length, 0);
/** A line of a title page ("by Jane Austen,", "PRIDE. and PREJUDICE"): short, and not a sentence. */
const isTitlePageLine = (text: string): boolean => wordCount(text) < 16 && !/[.!?…"”’]$/u.test(text);

/**
 * Picks which bare numbered headings ("IV.", "— 2 —", "[ 3 ]") are real: a
 * number counts when it starts again at 1 or follows the last one of its kind,
 * one skipped number allowed. A number out of sequence still counts when the
 * next one of its kind is the one after its place, which covers a misprint
 * ("XXVII" printed for XVII). So a signature like "M." in a letter is not a chapter.
 *
 * @returns The indexes of the blocks that are numbered headings.
 */
function numberedHeadings(items: readonly Block[]): Set<number> {
  const byKind = new Map<HeadingKind, { index: number; number: number }[]>();
  items.forEach((block, index) => {
    const heading = headingOfBlock(block);
    if (heading?.number === undefined) return;
    const list = byKind.get(heading.kind) ?? [];
    list.push({ index, number: heading.number });
    byKind.set(heading.kind, list);
  });

  const accepted = new Set<number>();
  for (const list of byKind.values()) {
    let last = 0;
    list.forEach(({ index, number }, k) => {
      if (number === 1 || (number > last && number <= last + 2)) {
        accepted.add(index);
        last = number;
      } else if (list[k + 1]?.number === last + 2) {
        accepted.add(index);
        last += 1;
      }
    });
  }
  return accepted;
}

interface Draft extends Chapter {
  kind: HeadingKind;
  /** The title without a parent heading in front of it. */
  ownTitle: string;
}

/** A line on its own that a contents list named: "Kaa’s Hunting" in The Jungle Book. */
function isListedTitle(block: Block, titles: ReadonlySet<string>): boolean {
  return block.length === 1 && block[0].length <= LONG_SUBTITLE && titles.has(normalise(block[0]));
}

interface Titles {
  /** Contents entries, normalised. */
  names: ReadonlySet<string>;
  /** Index of the first block that may use them. */
  from: number;
}

/** One pass over the blocks; `caps` also takes all-caps title lines as headings. */
function split(items: readonly Block[], bookTitle: string, titles: Titles, caps: boolean): Chapter[] {
  const prelude: string[] = [];
  const chapters: Draft[] = [];
  let current: Draft | undefined;
  let parent: { kind: HeadingKind; childKind: HeadingKind; title: string } | undefined;
  const numbered = numberedHeadings(items);

  for (let i = 0; i < items.length; i++) {
    const block = items[i];
    let heading = headingOfBlock(block);
    if (heading?.number !== undefined && !numbered.has(i)) heading = null;
    if (heading === null && i >= titles.from && isListedTitle(block, titles.names)) {
      heading = { label: block[0].replace(/\s+/gu, ' ').trim(), after: '', kind: 'listed' };
    }
    if (heading === null && caps && isCapsHeading(block, items[i + 1])) {
      heading = { label: block[0], after: '', kind: 'caps' };
    }

    if (heading !== null) {
      let subtitle = [heading.after, ...block.slice(1)].filter(Boolean).join(' ');
      if (subtitle === '' && block.length === 1 && i + 1 < items.length && isSubtitle(items[i + 1])) {
        subtitle = joinLines(items[++i]);
      }
      const ownTitle = subtitle === '' ? heading.label : `${heading.label}: ${subtitle}`;

      if (parent !== undefined && heading.kind !== parent.childKind) parent = undefined;
      // A preface or epilogue stands on its own, even after a heading left without text.
      if (heading.kind === 'section') parent = undefined;
      else if (current !== undefined && current.paragraphs.length === 0 && current.kind !== heading.kind) {
        parent = { kind: current.kind, childKind: heading.kind, title: current.ownTitle };
      }
      current = {
        title: parent === undefined ? ownTitle : `${parent.title} · ${ownTitle}`,
        ownTitle,
        kind: heading.kind,
        paragraphs: [],
      };
      chapters.push(current);
      continue;
    }
    const paragraph = joinLines(block);
    // Lines of "* * *" or dashes are scene breaks; there is nothing to type in them.
    if (!hasContent(paragraph)) continue;
    (current === undefined ? prelude : current.paragraphs).push(paragraph);
  }

  // A title page ahead of the text is not text to type.
  let skip = 0;
  while (skip < prelude.length && isTitlePageLine(prelude[skip])) skip++;
  const kept = prelude.slice(skip);
  const prose = kept.filter((p) => wordCount(p) >= PROSE_WORDS).length;
  const result: Chapter[] = chapters.map(({ title, paragraphs }) => ({ title, paragraphs }));
  if (chapters.length === 0 || prose >= PRELUDE_PROSE_PARAGRAPHS) {
    result.unshift({ title: bookTitle, paragraphs: chapters.length === 0 && kept.length === 0 ? prelude : kept });
  }
  return result.filter((chapter) => chapter.paragraphs.length > 0);
}

/**
 * Turns blocks into chapters.
 *
 * Text before the first heading is kept, titled with the book title, only
 * when it holds a few paragraphs of prose; a title page ahead of it is
 * dropped. With no headings at all the whole text is one chapter, unless
 * all-caps title lines split it into at least three. A heading with no text
 * of its own ("PART I") goes in front of the titles of the headings under it.
 * A line on its own that the contents list named is a heading too.
 * Chapters without paragraphs are dropped.
 *
 * @param blocks Blocks of text, credits and notes already removed.
 * @param bookTitle Title used for text that is not under a heading.
 */
export function buildChapters(blocks: readonly Block[], bookTitle: string): Chapter[] {
  const names = new Set<string>();
  const listed = dropLists(dropPageListings([...blocks]), names);
  // Cutting at "THE END" only removes blocks at the end, so the list's index still holds.
  const items = cutAtEnd(listed.items);
  const titles: Titles = { names, from: Math.min(listed.titlesFrom, items.length) };
  const chapters = split(items, bookTitle, titles, false);
  if (chapters.length > 1) return chapters;
  const byCaps = split(items, bookTitle, titles, true);
  return byCaps.length >= MIN_CAPS_CHAPTERS ? byCaps : chapters;
}
