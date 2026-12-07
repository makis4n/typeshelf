import { describe, expect, it } from 'vitest';
import {
  createCatalogueIndex,
  foldForSearch,
  formatAuthors,
  fromCatalogueFile,
  parseCatalogue,
  parseCsv,
  toCatalogueFile,
  type CatalogueEntry,
} from './catalogue';

describe('parseCsv', () => {
  it('splits plain fields and rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('keeps commas inside quoted fields', () => {
    expect(parseCsv('1,"Austen, Jane",en\n')).toEqual([['1', 'Austen, Jane', 'en']]);
  });

  it('turns doubled quotes inside a quoted field into one quote', () => {
    expect(parseCsv('1,"He said ""hi""",x\n')).toEqual([['1', 'He said "hi"', 'x']]);
  });

  it('keeps line breaks inside quoted fields', () => {
    expect(parseCsv('1,"Line one\nLine two",x\n2,y,z\n')).toEqual([
      ['1', 'Line one\nLine two', 'x'],
      ['2', 'y', 'z'],
    ]);
  });

  it('reads CRLF row ends', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('reads LF row ends', () => {
    expect(parseCsv('a,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('keeps the final row when there is no trailing newline', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('keeps empty fields', () => {
    expect(parseCsv('a,,c\n,,\n')).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
    ]);
  });

  it('keeps an empty quoted field at the end of the input', () => {
    expect(parseCsv('a,""')).toEqual([['a', '']]);
  });

  it('returns no rows for empty input', () => {
    expect(parseCsv('')).toEqual([]);
  });
});

describe('formatAuthors', () => {
  it('turns "Last, First, dates" into "First Last"', () => {
    expect(formatAuthors('Austen, Jane, 1775-1817')).toBe('Jane Austen');
  });

  it('drops pieces beyond the second, such as titles', () => {
    expect(formatAuthors('Tolstoy, Leo, graf, 1828-1910')).toBe('Leo Tolstoy');
  });

  it('leaves out translators', () => {
    expect(
      formatAuthors(
        'Tolstoy, Leo, graf, 1828-1910; Maude, Aylmer, 1858-1938 [Translator]; Maude, Louise, 1855-1939 [Translator]',
      ),
    ).toBe('Leo Tolstoy');
  });

  it('joins several authors with " & "', () => {
    expect(formatAuthors('Grimm, Jacob, 1785-1863; Grimm, Wilhelm, 1786-1859')).toBe('Jacob Grimm & Wilhelm Grimm');
  });

  it('gives an empty string when only a translator is listed', () => {
    expect(formatAuthors('Hall, J. Lesslie (John Lesslie), 1856-1928 [Translator]')).toBe('');
  });

  it('gives an empty string for an empty field', () => {
    expect(formatAuthors('')).toBe('');
  });

  it('leaves out editors and illustrators', () => {
    expect(formatAuthors('Doyle, Arthur Conan, 1859-1930; Paget, Sidney, 1860-1908 [Illustrator]; Smith, Ann [Editor]')).toBe(
      'Arthur Conan Doyle',
    );
  });

  it('removes parenthetical fuller names', () => {
    expect(formatAuthors('Hall, J. Lesslie (John Lesslie), 1856-1928')).toBe('J. Lesslie Hall');
  });

  it('removes a death-only date', () => {
    expect(formatAuthors('Anon, Poet, -1203')).toBe('Poet Anon');
  });

  it('removes a birth-only date with a question mark', () => {
    expect(formatAuthors('Smith, John, 1850?-')).toBe('John Smith');
  });

  it('removes an "active" date', () => {
    expect(formatAuthors('Smith, John, active 1600')).toBe('John Smith');
  });

  it('removes BCE dates', () => {
    expect(formatAuthors('Aristotle, 384 BCE-322 BCE')).toBe('Aristotle');
  });

  it('keeps a single-name author without the dates', () => {
    expect(formatAuthors('Homer, 751? BCE-651? BCE')).toBe('Homer');
  });

  it('keeps a single-name author with no dates', () => {
    expect(formatAuthors('Anonymous')).toBe('Anonymous');
  });

  it('ignores empty parts between semicolons', () => {
    expect(formatAuthors('Austen, Jane, 1775-1817;; ')).toBe('Jane Austen');
  });
});

const HEADER = 'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves';

describe('parseCatalogue', () => {
  it('reads id, title, author and language of a text', () => {
    const csv = `${HEADER}\n1342,Text,1998-06-01,Pride and Prejudice,en,"Austen, Jane, 1775-1817",,PR,\n`;
    expect(parseCatalogue(csv)).toEqual([
      { id: 1342, title: 'Pride and Prejudice', author: 'Jane Austen', language: 'en' },
    ]);
  });

  it('keeps only rows of type Text', () => {
    const csv = [
      HEADER,
      '1,Text,2000-01-01,A Book,en,"Doe, Jane",,,',
      '2,Sound,2000-01-01,An Audio Book,en,"Doe, Jane",,,',
      '3,Dataset,2000-01-01,Some Data,en,,,,',
      '4,Image,2000-01-01,A Picture,en,,,,',
    ].join('\n');
    expect(parseCatalogue(csv).map((e) => e.id)).toEqual([1]);
  });

  it('uses only the first title line, with spaces collapsed', () => {
    const csv = `${HEADER}\n3,Text,1990-01-01,"The United States   Bill of Rights\nThe Ten Original Amendments",en,,,,\n`;
    expect(parseCatalogue(csv)[0].title).toBe('The United States Bill of Rights');
  });

  it('uses only the first title line when lines end in CRLF', () => {
    const csv = `${HEADER}\r\n3,Text,1990-01-01,"First line\r\nSecond line",en,,,,\r\n`;
    expect(parseCatalogue(csv)[0].title).toBe('First line');
  });

  it('skips rows with a bad id', () => {
    const csv = [
      HEADER,
      'abc,Text,2000-01-01,Letters,en,,,,',
      ',Text,2000-01-01,Empty,en,,,,',
      '0,Text,2000-01-01,Zero,en,,,,',
      '-5,Text,2000-01-01,Negative,en,,,,',
      '1.5,Text,2000-01-01,Fraction,en,,,,',
      '7,Text,2000-01-01,Good,en,,,,',
    ].join('\n');
    expect(parseCatalogue(csv).map((e) => e.title)).toEqual(['Good']);
  });

  it('keeps the language as listed', () => {
    const csv = `${HEADER}\n8,Text,2000-01-01,Bilingual,en; fr,,,,\n`;
    expect(parseCatalogue(csv)[0].language).toBe('en; fr');
  });

  it('gives an empty author when only a translator is listed', () => {
    const csv = `${HEADER}\n16328,Text,2005-01-01,"Beowulf: An Anglo-Saxon Epic Poem",en,"Hall, J. Lesslie (John Lesslie), 1856-1928 [Translator]",,,\n`;
    expect(parseCatalogue(csv)[0]).toEqual({
      id: 16328,
      title: 'Beowulf: An Anglo-Saxon Epic Poem',
      author: '',
      language: 'en',
    });
  });

  it('finds columns by name whatever their order', () => {
    const csv = 'Title,Authors,Language,Type,Text#\nShuffled,"Doe, Jane",en,Text,9\n';
    expect(parseCatalogue(csv)).toEqual([{ id: 9, title: 'Shuffled', author: 'Jane Doe', language: 'en' }]);
  });

  it.each(['Text#', 'Type', 'Title', 'Language', 'Authors'])('throws a clear error when the %s column is missing', (name) => {
    const header = HEADER.split(',')
      .filter((c) => c !== name)
      .join(',');
    expect(() => parseCatalogue(`${header}\n1,Text,x,y,z\n`)).toThrow(`pg_catalog.csv has no "${name}" column`);
  });

  it('returns no entries for empty input', () => {
    expect(parseCatalogue('')).toEqual([]);
  });

  it('returns no entries for a header with no rows', () => {
    expect(parseCatalogue(`${HEADER}\n`)).toEqual([]);
  });
});

describe('toCatalogueFile and fromCatalogueFile', () => {
  const entries: CatalogueEntry[] = [
    { id: 1342, title: 'Pride and Prejudice', author: 'Jane Austen', language: 'en' },
    { id: 16328, title: 'Beowulf', author: '', language: 'en; fr' },
  ];

  it('writes one [id, title, author, language] row per entry', () => {
    expect(toCatalogueFile(entries)).toEqual([
      [1342, 'Pride and Prejudice', 'Jane Austen', 'en'],
      [16328, 'Beowulf', '', 'en; fr'],
    ]);
  });

  it('gives back the same entries after a round trip', () => {
    expect(fromCatalogueFile(toCatalogueFile(entries))).toEqual(entries);
  });

  it('round trips an empty catalogue', () => {
    expect(fromCatalogueFile(toCatalogueFile([]))).toEqual([]);
  });

  it('round trips through JSON', () => {
    expect(fromCatalogueFile(JSON.parse(JSON.stringify(toCatalogueFile(entries))))).toEqual(entries);
  });
});

describe('foldForSearch', () => {
  it('removes accents', () => {
    expect(foldForSearch('Les Misérables')).toBe('les miserables');
  });

  it('lower cases', () => {
    expect(foldForSearch('WAR And PEACE')).toBe('war and peace');
  });

  it('turns punctuation into single spaces', () => {
    expect(foldForSearch("Grimms' Fairy-Tales: Vol. 1")).toBe('grimms fairy tales vol 1');
  });

  it('trims the ends', () => {
    expect(foldForSearch('  ...Hello, world!  ')).toBe('hello world');
  });

  it('gives an empty string for only punctuation', () => {
    expect(foldForSearch('?! -- ...')).toBe('');
  });

  it('keeps letters of other scripts', () => {
    expect(foldForSearch('Мир и Хлеб')).toBe('мир и хлеб');
  });
});

describe('createCatalogueIndex search', () => {
  const entry = (id: number, title: string, author = '', language = 'en'): CatalogueEntry => ({
    id,
    title,
    author,
    language,
  });
  const ids = (results: CatalogueEntry[]): number[] => results.map((r) => r.id);

  const books = [
    entry(1342, 'Pride and Prejudice', 'Jane Austen'),
    entry(2600, 'War and Peace', 'Leo Tolstoy'),
    entry(135, 'Les Misérables', 'Victor Hugo', 'fr'),
    entry(16328, 'Beowulf: An Anglo-Saxon Epic Poem', ''),
  ];
  const index = createCatalogueIndex(books);

  it('matches the start of a word in the title', () => {
    expect(ids(index.search('prid', 10))).toEqual([1342]);
  });

  it('does not match the middle of a word', () => {
    expect(index.search('ride', 10)).toEqual([]);
  });

  it('requires every query word to match', () => {
    expect(ids(index.search('war pride', 10))).toEqual([]);
    expect(ids(index.search('pride prej', 10))).toEqual([1342]);
  });

  it('matches words of the title in any order', () => {
    expect(ids(index.search('peace war', 10))).toEqual([2600]);
  });

  it('matches the author', () => {
    expect(ids(index.search('austen', 10))).toEqual([1342]);
  });

  it('matches words split between title and author', () => {
    expect(ids(index.search('tolstoy war', 10))).toEqual([2600]);
  });

  it('ignores accents in the query', () => {
    expect(ids(index.search('miserables', 10))).toEqual([135]);
  });

  it('ignores accents in the data when the query has them', () => {
    expect(ids(index.search('Misérables', 10))).toEqual([135]);
  });

  it('ignores case', () => {
    expect(ids(index.search('PRIDE', 10))).toEqual([1342]);
  });

  it('ignores punctuation in the query and the title', () => {
    expect(ids(index.search('anglo saxon', 10))).toEqual([16328]);
    expect(ids(index.search('beowulf:', 10))).toEqual([16328]);
  });

  it('finds nothing when no book matches', () => {
    expect(index.search('zzzz', 10)).toEqual([]);
  });

  it('returns the original entries', () => {
    expect(index.search('pride', 10)[0]).toBe(books[0]);
  });

  it('returns nothing for an empty query', () => {
    expect(index.search('', 10)).toEqual([]);
  });

  it('returns nothing for a whitespace query', () => {
    expect(index.search('   \t ', 10)).toEqual([]);
  });

  it('returns nothing for a query of only punctuation', () => {
    expect(index.search('?!', 10)).toEqual([]);
    expect(index.search('-- ..', 10)).toEqual([]);
  });

  it('returns nothing when the limit is 0', () => {
    expect(index.search('pride', 0)).toEqual([]);
  });

  it('returns nothing when the limit is negative', () => {
    expect(index.search('pride', -3)).toEqual([]);
  });

  it('works on an empty catalogue', () => {
    expect(createCatalogueIndex([]).search('pride', 10)).toEqual([]);
  });

  describe('ranking', () => {
    const ranked = createCatalogueIndex([
      entry(5, 'A Tale of Dickens', 'Someone Else'), // contains the word, does not start with it
      entry(6, 'Tale of Two Cities', 'Charles Dickens'), // starts with the query
      entry(7, 'The Tale', 'Nobody'), // contains the word but does not start with it
      entry(8, 'Tale of Years', 'Nobody'), // starts with the query
      entry(9, 'Tale', 'Nobody'), // equals the query
      entry(3, 'Tale Again', 'Nobody'), // starts with the query, lower id
    ]);

    it('puts a title equal to the query first, then titles starting with it, then the rest', () => {
      expect(ids(ranked.search('tale', 10))).toEqual([9, 3, 6, 8, 5, 7]);
    });

    it('ranks a title equal to the query above everything, whatever its id', () => {
      const idx = createCatalogueIndex([entry(1, 'Moby Dick Annotated'), entry(99, 'Moby Dick')]);
      expect(ids(idx.search('moby dick', 10))).toEqual([99, 1]);
    });

    it('ranks a title starting with the query above a title only containing it', () => {
      const idx = createCatalogueIndex([entry(1, 'The Great Gatsby'), entry(50, 'Gatsby Returns')]);
      expect(ids(idx.search('gatsby', 10))).toEqual([50, 1]);
    });

    it('ranks all words in the title above a mix of title and author', () => {
      const idx = createCatalogueIndex([
        entry(1, 'Letters', 'Anne Frank'), // mixed
        entry(2, 'Frank Letters', 'Someone'), // both in title (also starts with "frank", not with "letters frank")
      ]);
      expect(ids(idx.search('letters frank', 10))).toEqual([2, 1]);
    });

    it('ranks all words in the author above a mix of title and author', () => {
      const idx = createCatalogueIndex([
        entry(1, 'Charles Notes', 'Henry Dickens'), // "charles" in title, "dickens" in author: mixed
        entry(2, 'Other Work', 'Charles Dickens'), // both words in author
      ]);
      expect(ids(idx.search('charles dickens', 10))).toEqual([2, 1]);
    });

    it('ranks a mixed match last', () => {
      const idx = createCatalogueIndex([
        entry(1, 'Sketches', 'Charles Dickens'), // mixed
        entry(9, 'Charles Sketches', 'Nobody'), // all in title
      ]);
      expect(ids(idx.search('charles sketches', 10))).toEqual([9, 1]);
    });

    it('puts lower ids first within the same rank', () => {
      const idx = createCatalogueIndex([entry(30, 'Sea Stories'), entry(10, 'Sea Tales'), entry(20, 'Sea Songs')]);
      expect(ids(idx.search('sea', 10))).toEqual([10, 20, 30]);
    });

    it('applies the rank before the limit', () => {
      const idx = createCatalogueIndex([entry(1, 'The Tale'), entry(2, 'Tale of Years'), entry(3, 'Tale')]);
      expect(ids(idx.search('tale', 1))).toEqual([3]);
    });
  });

  describe('limit', () => {
    const many = createCatalogueIndex(Array.from({ length: 20 }, (_, i) => entry(i + 1, `Sea Story ${i + 1}`)));

    it('returns at most the limit', () => {
      expect(many.search('sea', 5)).toHaveLength(5);
    });

    it('returns the best ones within the limit', () => {
      expect(ids(many.search('sea', 3))).toEqual([1, 2, 3]);
    });

    it('returns all matches when the limit is larger', () => {
      expect(many.search('sea', 100)).toHaveLength(20);
    });
  });
});
