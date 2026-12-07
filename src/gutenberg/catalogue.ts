/**
 * Project Gutenberg's catalogue, for searching books in the browser.
 *
 * Gutenberg asks automated tools to use its machine-readable catalogue rather
 * than its website (gutenberg.org/ebooks/offline_catalogs.html, read 7 Dec
 * 2026). `pg_catalog.csv` there is rebuilt weekly and is in the public domain.
 * `scripts/build-catalogue.ts` turns it into a compact file that the site
 * serves, and the browser searches that file, so no server spends CPU on it.
 *
 * Free of imports, so Node can run the build script straight from TypeScript.
 */

export interface CatalogueEntry {
  /** The Gutenberg ebook number. */
  id: number;
  title: string;
  /** Authors as "First Last", joined with " & "; empty when none is listed. */
  author: string;
  /** Language codes as listed ("en", or "en; fr"). */
  language: string;
}

/** The served file: one `[id, title, author, language]` row per book. */
export type CatalogueFile = [number, string, string, string][];

/** Splits CSV text into rows of fields (quoted fields may hold commas, quotes and line breaks). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Turns the catalogue's author field into display names. Translators,
 * editors, illustrators and other contributors (marked "[Translator]") are
 * left out, and so are dates.
 *
 * @example formatAuthors('Tolstoy, Leo, graf, 1828-1910; Maude, Aylmer, 1858-1938 [Translator]') // 'Leo Tolstoy'
 */
export function formatAuthors(raw: string): string {
  return raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '' && !/\[[^\]]+\]$/u.test(part))
    .map((part) => {
      const pieces = part
        .split(',')
        .map((piece) => piece.trim())
        // Life dates: "1775-1817", "-1203", "1850?-", "active 1600", "BCE"
        .filter((piece) => piece !== '' && !/^(?:active\s+)?\d*\??\s*(?:BCE?)?\s*-?\s*\d*\??\s*(?:BCE?)?$/iu.test(piece));
      // Fuller forms in brackets: "Hall, J. Lesslie (John Lesslie)"
      const names = pieces.map((piece) => piece.replace(/\s*\([^)]*\)/gu, ''));
      return names.length >= 2 ? `${names[1]} ${names[0]}`.trim() : (names[0] ?? '');
    })
    .filter((name) => name !== '')
    .join(' & ');
}

/**
 * Reads `pg_catalog.csv` (header: Text#, Type, Issued, Title, Language,
 * Authors, …), keeping only texts: Gutenberg also lists audio books, images and datasets.
 */
export function parseCatalogue(csv: string): CatalogueEntry[] {
  const [header, ...rows] = parseCsv(csv);
  if (header === undefined) return [];
  const column = (name: string): number => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`pg_catalog.csv has no "${name}" column`);
    return index;
  };
  const idAt = column('Text#');
  const typeAt = column('Type');
  const titleAt = column('Title');
  const languageAt = column('Language');
  const authorsAt = column('Authors');

  const entries: CatalogueEntry[] = [];
  for (const row of rows) {
    const id = Number(row[idAt]);
    if (row[typeAt] !== 'Text' || !Number.isInteger(id) || id <= 0) continue;
    entries.push({
      id,
      // Long titles carry a subtitle on following lines; the first line is enough to find a book.
      title: (row[titleAt] ?? '').split(/\r?\n/u)[0].replace(/\s+/gu, ' ').trim(),
      author: formatAuthors(row[authorsAt] ?? ''),
      language: (row[languageAt] ?? '').trim(),
    });
  }
  return entries;
}

export const toCatalogueFile = (entries: readonly CatalogueEntry[]): CatalogueFile =>
  entries.map((e) => [e.id, e.title, e.author, e.language]);

export const fromCatalogueFile = (file: CatalogueFile): CatalogueEntry[] =>
  file.map(([id, title, author, language]) => ({ id, title, author, language }));

/** Lower case, no accents, letters and digits only, words split by single spaces. */
export function foldForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export interface CatalogueIndex {
  /**
   * Books whose title or author has a word starting with each word of the
   * query, in any order. A title equal to the query comes first, then one
   * that starts with it, then books where all the words are in the title or
   * all in the author, then the rest. Within each rank lower ebook numbers
   * come first (the early numbers are the best-known books).
   */
  search(query: string, limit: number): CatalogueEntry[];
}

/** Prepares the entries for searching; build it once and reuse it for every query. */
export function createCatalogueIndex(entries: readonly CatalogueEntry[]): CatalogueIndex {
  const prepared = entries.map((entry) => ({
    entry,
    title: ` ${foldForSearch(entry.title)}`,
    author: ` ${foldForSearch(entry.author)}`,
  }));

  return {
    search(query, limit) {
      const folded = foldForSearch(query);
      const words = folded.split(' ').filter((word) => word !== '');
      if (words.length === 0 || limit <= 0) return [];

      const hits: { entry: CatalogueEntry; rank: number }[] = [];
      for (const { entry, title, author } of prepared) {
        let inTitle = 0;
        let matched = true;
        for (const word of words) {
          const needle = ` ${word}`;
          if (title.includes(needle)) inTitle++;
          else if (!author.includes(needle)) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
        // Every word in the title, or every word in the author ("austen"), is a better match than a mix.
        const rank =
          title === ` ${folded}` ? 0 : title.startsWith(` ${folded}`) ? 1 : inTitle === words.length || inTitle === 0 ? 2 : 3;
        hits.push({ entry, rank });
      }
      hits.sort((a, b) => a.rank - b.rank || a.entry.id - b.entry.id);
      return hits.slice(0, limit).map((hit) => hit.entry);
    },
  };
}
