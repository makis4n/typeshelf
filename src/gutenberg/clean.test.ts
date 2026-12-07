import { describe, expect, it } from 'vitest';
import { buildPassage } from '../engine/text';
import { cleanGutenberg, GutenbergFormatError } from './clean';

const HEADER = [
  'Title: The Quiet Harbour',
  '',
  'Author: Jane Example',
  '',
  'Language: English',
  '',
  '*** START OF THE PROJECT GUTENBERG EBOOK THE QUIET HARBOUR ***',
].join('\n');
const FOOTER = '*** END OF THE PROJECT GUTENBERG EBOOK THE QUIET HARBOUR ***\nLicense text here.';

/** A complete file around a body. */
const file = (body: string, header = HEADER, footer = FOOTER): string =>
  `${header}\n\n${body}\n\n${footer}\n`;

const paragraphsOf = async (body: string): Promise<string[]> =>
  (await cleanGutenberg(file(body), 1)).chapters.flatMap((c) => c.paragraphs);

describe('cleanGutenberg metadata', () => {
  it('reads title, author and language and builds the id', async () => {
    const book = await cleanGutenberg(file('Some text.'), 42);
    expect(book).toMatchObject({
      id: 'gutenberg:42',
      title: 'The Quiet Harbour',
      author: 'Jane Example',
      language: 'en',
      source: 'gutenberg',
    });
  });

  it('joins a title that wraps onto indented lines', async () => {
    const header = [
      'Title: A Very Long Title That',
      '       Wraps Twice,',
      '       Over Three Lines',
      'Author: Jane Example',
      '*** START OF THE PROJECT GUTENBERG EBOOK X ***',
    ].join('\n');
    const book = await cleanGutenberg(file('Text.', header), 1);
    expect(book.title).toBe('A Very Long Title That Wraps Twice, Over Three Lines');
    expect(book.author).toBe('Jane Example');
  });

  it('maps language names to BCP 47 and falls back to und', async () => {
    const cases: [string, string][] = [
      ['French', 'fr'],
      ['German', 'de'],
      ['Spanish', 'es'],
      ['Italian', 'it'],
      ['Portuguese', 'pt'],
      ['Dutch', 'nl'],
      ['Swedish', 'sv'],
      ['Finnish', 'fi'],
      ['Latin', 'la'],
      ['Klingon', 'und'],
    ];
    for (const [name, tag] of cases) {
      const header = `Title: T\nLanguage: ${name}\n*** START OF THE PROJECT GUTENBERG EBOOK T ***`;
      expect((await cleanGutenberg(file('Text.', header), 1)).language).toBe(tag);
    }
  });

  it('uses und without a Language line and Unknown without an Author line', async () => {
    const header = 'Title: T\n*** START OF THE PROJECT GUTENBERG EBOOK T ***';
    const book = await cleanGutenberg(file('Text.', header), 1);
    expect(book.language).toBe('und');
    expect(book.author).toBe('Unknown');
  });

  it('fingerprints the raw input as lowercase hex SHA-256', async () => {
    const book = await cleanGutenberg('Title: T\n*** START OF THE PROJECT GUTENBERG EBOOK T ***\nHi.\n', 1);
    const expected = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('Title: T\n*** START OF THE PROJECT GUTENBERG EBOOK T ***\nHi.\n'),
    );
    const hex = Array.from(new Uint8Array(expected), (b) => b.toString(16).padStart(2, '0')).join('');
    expect(book.fingerprint).toBe(hex);
    expect(book.fingerprint).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe('cleanGutenberg markers', () => {
  const variants: [string, string, string][] = [
    ['THE', '*** START OF THE PROJECT GUTENBERG EBOOK X ***', '*** END OF THE PROJECT GUTENBERG EBOOK X ***'],
    ['THIS', '*** START OF THIS PROJECT GUTENBERG EBOOK X ***', '*** END OF THIS PROJECT GUTENBERG EBOOK X ***'],
    ['no space', '***START OF THE PROJECT GUTENBERG EBOOK X***', '***END OF THE PROJECT GUTENBERG EBOOK X***'],
  ];
  for (const [name, start, end] of variants) {
    it(`handles the "${name}" variant`, async () => {
      const raw = `Title: T\n${start}\n\nInside text here.\n\n${end}\nOutside text.\n`;
      const book = await cleanGutenberg(raw, 1);
      expect(book.chapters.flatMap((c) => c.paragraphs)).toEqual(['Inside text here.']);
    });
  }

  it('cuts at the old "End of the Project Gutenberg EBook" line when there is no end marker', async () => {
    const raw = `${HEADER}\n\nKept.\n\nEnd of the Project Gutenberg EBook of The Quiet Harbour\n\nLicense.\n`;
    expect(await paragraphsOf('Kept.').then(() => cleanGutenberg(raw, 1))).toMatchObject({
      chapters: [{ paragraphs: ['Kept.'] }],
    });
  });

  it("cuts at \"End of Project Gutenberg's\" when there is no end marker", async () => {
    const raw = `${HEADER}\n\nKept.\n\nEnd of Project Gutenberg's The Quiet Harbour, by Jane\n\nLicense.\n`;
    expect((await cleanGutenberg(raw, 1)).chapters[0].paragraphs).toEqual(['Kept.']);
  });

  it('keeps everything to the end of the file when no end form exists', async () => {
    const raw = `${HEADER}\n\nOne.\n\nTwo.\n`;
    expect((await cleanGutenberg(raw, 1)).chapters[0].paragraphs).toEqual(['One.', 'Two.']);
  });

  it('throws GutenbergFormatError without a start marker', async () => {
    await expect(cleanGutenberg('Just some text.\n\nMore text.', 1)).rejects.toBeInstanceOf(GutenbergFormatError);
  });
});

describe('cleanGutenberg input normalisation', () => {
  it('strips a BOM', async () => {
    const book = await cleanGutenberg(`﻿${file('Text.')}`, 1);
    expect(book.title).toBe('The Quiet Harbour');
  });

  it('handles CRLF and lone CR line endings', async () => {
    const crlf = file('First line\nwrapped on.\n\nSecond paragraph.').replace(/\n/gu, '\r\n');
    expect((await cleanGutenberg(crlf, 1)).chapters[0].paragraphs).toEqual([
      'First line wrapped on.',
      'Second paragraph.',
    ]);
    const cr = file('Alpha\nbeta.\n\nGamma.').replace(/\n/gu, '\r');
    expect((await cleanGutenberg(cr, 1)).chapters[0].paragraphs).toEqual(['Alpha beta.', 'Gamma.']);
  });
});

describe('cleanGutenberg removals', () => {
  it('drops production credits after the start marker', async () => {
    const body = 'Produced by Some Volunteers and the\nOnline Team\n\nE-text prepared by Someone\n\nReal text.';
    expect(await paragraphsOf(body)).toEqual(['Real text.']);
  });

  it('drops Transcribed from credits but not the same words later in the text', async () => {
    const body = 'Transcribed from the 1900 edition by A. Person\n\nReal text.\n\nProduced by hand, she said.';
    expect(await paragraphsOf(body)).toEqual(['Real text.', 'Produced by hand, she said.']);
  });

  it("drops transcriber's notes, bracketed or not", async () => {
    const body = [
      "Transcriber's Note:\nSpelling is as printed.",
      "[Transcriber's Note: The cover\n\nis public domain.]",
      'Real text.',
    ].join('\n\n');
    expect(await paragraphsOf(body)).toEqual(['Real text.']);
  });

  it('drops [Illustration] lines, with and without captions', async () => {
    const body = '[Illustration]\n\nBefore.\n\n[Illustration: A boat on\nthe water]\n\nAfter.';
    expect(await paragraphsOf(body)).toEqual(['Before.', 'After.']);
  });

  it('drops a table of contents ended by a repeated heading', async () => {
    const body = [
      'CONTENTS',
      'CHAPTER I. The Arrival\nCHAPTER II. The Storm\nCHAPTER III. The Leaving',
      'CHAPTER I',
      'The Arrival',
      'The boat came into the harbour on a grey morning with all the villagers watching.',
      'CHAPTER II',
      'The Storm',
      'The wind rose before noon and the sea turned white against the long stone wall.',
    ].join('\n\n');
    const book = await cleanGutenberg(file(body), 1);
    expect(book.chapters.map((c) => c.title)).toEqual(['CHAPTER I: The Arrival', 'CHAPTER II: The Storm']);
    expect(book.chapters.flatMap((c) => c.paragraphs).join(' ')).not.toMatch(/CONTENTS|Leaving/u);
  });

  it('drops a contents list with one entry per paragraph, ended by prose', async () => {
    const body = [
      'CONTENTS',
      'Arrival',
      'Storm',
      'Leaving',
      'The boat came into the harbour on a grey morning with all the villagers watching.',
    ].join('\n\n');
    expect(await paragraphsOf(body)).toEqual([
      'The boat came into the harbour on a grey morning with all the villagers watching.',
    ]);
  });

  it('does not treat a lone "Contents" line as a table of contents', async () => {
    const body =
      'The boat came into the harbour on a grey morning with all the villagers watching.\n\nContents\n\n' +
      'Nobody on the quay said a word until the ropes were tied and the engine had stopped.';
    expect(await paragraphsOf(body)).toHaveLength(3);
  });

  it('drops scene-break lines made only of symbols', async () => {
    expect(await paragraphsOf('One.\n\n* * * * *\n\nTwo.')).toEqual(['One.', 'Two.']);
  });
});

describe('cleanGutenberg paragraphs', () => {
  it('joins hard-wrapped lines with a single space and collapses spaces', async () => {
    expect(await paragraphsOf('The first   line\n   continues here\nand ends.\n\n\n\nNext one.')).toEqual([
      'The first line continues here and ends.',
      'Next one.',
    ]);
  });

  it('joins a hyphenated line break without inventing a space or removing the hyphen', async () => {
    expect(await paragraphsOf('A well-\nknown fact about the har-\nbour.')).toEqual([
      'A well-known fact about the har-bour.',
    ]);
  });

  it('does not join a spaced dash onto the next word', async () => {
    expect(await paragraphsOf('Wait -\nthen go.')).toEqual(['Wait - then go.']);
  });

  it('never returns an empty paragraph', async () => {
    const body = '\n   \n\n[Illustration]\n\nText.\n\n   \t\n\n[Footnote 1: Gone.]\n\n';
    const paragraphs = await paragraphsOf(body);
    expect(paragraphs).toEqual(['Text.']);
    expect(paragraphs.every((p) => p.trim() !== '')).toBe(true);
  });

  it('leaves punctuation and curly quotes as printed', async () => {
    const text = '“Hello,” she said — it’s “fine”...';
    expect(await paragraphsOf(text)).toEqual([text]);
  });
});

describe('cleanGutenberg emphasis', () => {
  it('removes _underscore_ and *asterisk* markers', async () => {
    expect(await paragraphsOf('It was _very_ cold and *quite* dark.')).toEqual(['It was very cold and quite dark.']);
  });

  it('removes emphasis that wraps across lines', async () => {
    expect(await paragraphsOf('She said _it was\nvery late_ and left.')).toEqual(['She said it was very late and left.']);
  });

  it('keeps underscores inside words', async () => {
    expect(await paragraphsOf('The file_name stays and so_does_this.')).toEqual(['The file_name stays and so_does_this.']);
  });
});

describe('cleanGutenberg footnotes', () => {
  it('removes inline markers like [1], [12], [A] and [*]', async () => {
    expect(await paragraphsOf('One[1] two [12] three [A] four[*] five.')).toEqual(['One two three four five.']);
  });

  it('removes [Footnote N: …] bodies on one line', async () => {
    expect(await paragraphsOf('Text before.[1]\n\n[Footnote 1: A short note.]\n\nText after.')).toEqual([
      'Text before.',
      'Text after.',
    ]);
  });

  it('removes a [Footnote] that spans lines and paragraphs, with brackets inside', async () => {
    const body = 'Before.\n\n[Footnote 2: First part of the note [sic]\nstill going.\n\nSecond paragraph of the note.]\n\nAfter.';
    expect(await paragraphsOf(body)).toEqual(['Before.', 'After.']);
  });

  it('removes a footnote written in the middle of a paragraph', async () => {
    expect(await paragraphsOf('Start [Footnote 3: aside] finish.')).toEqual(['Start finish.']);
  });

  it('removes a trailing FOOTNOTES section', async () => {
    const body = 'Main text here.[1]\n\nMore text.\n\nFOOTNOTES\n\n[1] The first note.\n\n[2] The second note.';
    expect(await paragraphsOf(body)).toEqual(['Main text here.', 'More text.']);
  });
});

describe('cleanGutenberg chapters', () => {
  const prose = (n: number): string => `Paragraph ${n} has enough plain words in it to count as prose here.`;

  it('makes one chapter titled with the book title when there are no headings', async () => {
    const book = await cleanGutenberg(file('A short tale.\n\nIt ended well.'), 1);
    expect(book.chapters).toEqual([{ title: 'The Quiet Harbour', paragraphs: ['A short tale.', 'It ended well.'] }]);
  });

  it('detects the heading forms', async () => {
    const headings = [
      'CHAPTER I',
      'Chapter 1',
      'CHAPTER I.',
      'CHAPTER ONE',
      'BOOK I',
      'PART ONE',
      'ACT I',
      'I',
      'II.',
      'Chapter twenty-one',
    ];
    const body = headings.map((h, i) => `${h}\n\n${prose(i)}`).join('\n\n');
    const book = await cleanGutenberg(file(body), 1);
    expect(book.chapters.map((c) => c.title)).toEqual([
      'CHAPTER I',
      'Chapter 1',
      'CHAPTER I',
      'CHAPTER ONE',
      'BOOK I',
      'PART ONE',
      'ACT I',
      'I',
      'II',
      'Chapter twenty-one',
    ]);
    expect(book.chapters.every((c) => c.paragraphs.length === 1)).toBe(true);
  });

  it('adds a subtitle from the same line, the same block or the next block', async () => {
    const body = [
      'CHAPTER I. Down the Hole',
      prose(1),
      'CHAPTER II\nThe Pool\nof Tears',
      prose(2),
      'CHAPTER III',
      'A MAD TEA-PARTY',
      prose(3),
    ].join('\n\n');
    const book = await cleanGutenberg(file(body), 1);
    expect(book.chapters.map((c) => c.title)).toEqual([
      'CHAPTER I: Down the Hole',
      'CHAPTER II: The Pool of Tears',
      'CHAPTER III: A MAD TEA-PARTY',
    ]);
  });

  it('does not take a sentence as a subtitle', async () => {
    const book = await cleanGutenberg(file(`CHAPTER I\n\nIt rained.\n\n${prose(1)}`), 1);
    expect(book.chapters).toEqual([{ title: 'CHAPTER I', paragraphs: ['It rained.', prose(1)] }]);
  });

  it('does not treat ordinary lines that start with a heading word as headings', async () => {
    const body = ['Part of the road was flooded.', 'Book learning is not everything.'].join('\n\n');
    const book = await cleanGutenberg(file(body), 1);
    expect(book.chapters).toHaveLength(1);
    expect(book.chapters[0].title).toBe('The Quiet Harbour');
  });

  it('keeps text before the first heading only with enough prose', async () => {
    const withPreface = await cleanGutenberg(file(`${prose(1)}\n\n${prose(2)}\n\n${prose(3)}\n\nCHAPTER I\n\n${prose(4)}`), 1);
    expect(withPreface.chapters.map((c) => c.title)).toEqual(['The Quiet Harbour', 'CHAPTER I']);
    expect(withPreface.chapters[0].paragraphs).toHaveLength(3);

    const titlePage = await cleanGutenberg(file(`THE QUIET HARBOUR\n\nby Jane Example\n\nCHAPTER I\n\n${prose(4)}`), 1);
    expect(titlePage.chapters.map((c) => c.title)).toEqual(['CHAPTER I']);
  });

  it('drops chapters with no paragraphs', async () => {
    const book = await cleanGutenberg(file(`CHAPTER I\n\n${prose(1)}\n\nCHAPTER II\n\n[Illustration]`), 1);
    expect(book.chapters.map((c) => c.title)).toEqual(['CHAPTER I']);
  });

  it('returns no chapters for an empty body', async () => {
    expect((await cleanGutenberg(file(''), 1)).chapters).toEqual([]);
  });
});

describe('cleanGutenberg output feeds the typing engine', () => {
  it('keeps every paragraph when passed to buildPassage', async () => {
    const body = [
      'Produced by Volunteers',
      'CHAPTER I',
      'The boat came in\nwith the tide.[1] It was _late_.',
      '[Footnote 1: Gone.]',
      '“Hello,” she said — softly.',
      'CHAPTER II',
      'Another well-\nknown scene.',
    ].join('\n\n');
    const book = await cleanGutenberg(file(body.replace(/\n/gu, '\r\n')), 7);
    for (const chapter of book.chapters) {
      const passage = buildPassage(chapter.paragraphs);
      expect(passage.paraStart).toHaveLength(chapter.paragraphs.length);
    }
    expect(book.chapters.flatMap((c) => c.paragraphs)).toHaveLength(3);
  });
});

describe('cleanGutenberg real-book layouts', () => {
  const prose = (n: number): string => `Paragraph ${n} has enough plain words in it to count as prose here.`;
  const chaptersOf = async (body: string) => (await cleanGutenberg(file(body), 1)).chapters;
  const titlesOf = async (body: string): Promise<string[]> => (await chaptersOf(body)).map((c) => c.title);

  describe('section headings', () => {
    it('turns PREFACE, INTRODUCTION, FIRST EPILOGUE and Dedication into chapters titled as printed', async () => {
      const headings = ['PREFACE', 'PREFACE.', 'TRANSLATOR’S PREFACE', 'INTRODUCTION', 'FIRST EPILOGUE', 'Dedication'];
      const body = headings.map((h, i) => `${h}\n\n${prose(i)}`).join('\n\n');
      expect(await titlesOf(body)).toEqual([
        'PREFACE',
        'PREFACE',
        'TRANSLATOR’S PREFACE',
        'INTRODUCTION',
        'FIRST EPILOGUE',
        'Dedication',
      ]);
    });
  });

  describe('Roman numeral with a title', () => {
    it('takes "I. A SCANDAL IN BOHEMIA" as a heading titled "I: A SCANDAL IN BOHEMIA"', async () => {
      const book = await chaptersOf(`I. A SCANDAL IN BOHEMIA\n\n${prose(1)}`);
      expect(book).toEqual([{ title: 'I: A SCANDAL IN BOHEMIA', paragraphs: [prose(1)] }]);
    });

    it('does not take "I. The man came in." as a heading', async () => {
      const book = await chaptersOf(`I. The man came in.\n\n${prose(1)}`);
      expect(book).toEqual([{ title: 'The Quiet Harbour', paragraphs: ['I. The man came in.', prose(1)] }]);
    });
  });

  describe('dashed and bracketed numbers', () => {
    it('takes "— I —" lines as headings', async () => {
      const body = `— I —\n\n${prose(1)}\n\n— II —\n\n${prose(2)}`;
      expect(await titlesOf(body)).toEqual(['I', 'II']);
    });

    it('takes "[ 1 ]" lines as headings', async () => {
      const body = `[ 1 ]\n\n${prose(1)}\n\n[ 2 ]\n\n${prose(2)}`;
      expect(await titlesOf(body)).toEqual(['1', '2']);
    });

    it('still removes an inline footnote marker like "word[1]"', async () => {
      expect(await paragraphsOf('A word[1] and then more.')).toEqual(['A word and then more.']);
    });
  });

  describe('numbering in sequence', () => {
    it('accepts I, II, III', async () => {
      const body = ['I', 'II', 'III'].map((h, i) => `${h}\n\n${prose(i)}`).join('\n\n');
      expect(await titlesOf(body)).toEqual(['I', 'II', 'III']);
    });

    it('keeps a signature line "M." after "II" as a paragraph', async () => {
      const body = `I\n\n${prose(1)}\n\nII\n\n${prose(2)}\n\nM.\n\n${prose(3)}`;
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['I', 'II']);
      expect(book[1].paragraphs).toEqual([prose(2), 'M.', prose(3)]);
    });

    it('lets the numbering restart at I', async () => {
      const body = ['I', 'II', 'I', 'II'].map((h, i) => `${h}\n\n${prose(i)}`).join('\n\n');
      expect(await titlesOf(body)).toEqual(['I', 'II', 'I', 'II']);
    });

    it('accepts one skipped number (I, III)', async () => {
      const body = ['I', 'III'].map((h, i) => `${h}\n\n${prose(i)}`).join('\n\n');
      expect(await titlesOf(body)).toEqual(['I', 'III']);
    });

    it('tolerates a misprint when the next number fits (I, II, XXVII, IV)', async () => {
      const body = ['I', 'II', 'XXVII', 'IV'].map((h, i) => `${h}\n\n${prose(i)}`).join('\n\n');
      expect(await titlesOf(body)).toEqual(['I', 'II', 'XXVII', 'IV']);
    });

    it('counts each kind of heading on its own', async () => {
      const body = `I\n\n${prose(1)}\n\n— I —\n\n${prose(2)}\n\nII\n\n${prose(3)}\n\n— II —\n\n${prose(4)}`;
      expect(await titlesOf(body)).toEqual(['I', 'I', 'II', 'II']);
    });
  });

  describe('parent headings', () => {
    it('puts an empty "PART I" in front of the chapters under it, and "PART II" resets it', async () => {
      const body = [
        'PART I',
        'CHAPTER I',
        prose(1),
        'CHAPTER II',
        prose(2),
        'PART II',
        'CHAPTER I',
        prose(3),
      ].join('\n\n');
      expect(await titlesOf(body)).toEqual(['PART I · CHAPTER I', 'PART I · CHAPTER II', 'PART II · CHAPTER I']);
    });

    it('does not make a heading with text a parent', async () => {
      const body = ['PART I', prose(1), 'CHAPTER I', prose(2)].join('\n\n');
      expect(await titlesOf(body)).toEqual(['PART I', 'CHAPTER I']);
    });

    it('puts an empty "BOOK I" in front of "CHAPTER I"', async () => {
      const body = ['BOOK I', 'CHAPTER I', prose(1)].join('\n\n');
      expect(await titlesOf(body)).toEqual(['BOOK I · CHAPTER I']);
    });

    it('handles the Sherlock Holmes layout with parts numbered under a titled story', async () => {
      const body = [
        'I. A SCANDAL IN BOHEMIA',
        'I.',
        prose(1),
        'II.',
        prose(2),
        'II. THE RED-HEADED LEAGUE',
        prose(3),
      ].join('\n\n');
      expect(await titlesOf(body)).toEqual([
        'I: A SCANDAL IN BOHEMIA · I',
        'I: A SCANDAL IN BOHEMIA · II',
        'II: THE RED-HEADED LEAGUE',
      ]);
    });

    it('ends a parent when a heading of a third kind arrives', async () => {
      const body = ['PART I', 'CHAPTER I', prose(1), 'BOOK I', prose(2), 'CHAPTER II', prose(3)].join('\n\n');
      expect(await titlesOf(body)).toEqual(['PART I · CHAPTER I', 'BOOK I', 'CHAPTER II']);
    });
  });

  describe('contents handling', () => {
    const jungleContents = 'Contents\n\n      Mowgli’s Brothers\n      Kaa’s Hunting\n      The White Seal';

    it('removes a contents where CHAPTER I repeats under each PART and keeps the preface after it', async () => {
      const body = [
        'CONTENTS',
        'PART I\nCHAPTER I\nCHAPTER II\nPART II\nCHAPTER I\nCHAPTER II',
        'TRANSLATOR’S PREFACE',
        prose(1),
        'PART I',
        'CHAPTER I',
        prose(2),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['TRANSLATOR’S PREFACE', 'PART I · CHAPTER I']);
      expect(book.flatMap((c) => c.paragraphs)).toEqual([prose(1), prose(2)]);
    });

    it('ends a title-case contents at the first repeated entry and uses later matching lines as titles', async () => {
      const body = [
        jungleContents,
        'Mowgli’s Brothers',
        prose(1),
        'KAA’S HUNTING',
        prose(2),
        'The   White Seal',
        prose(3),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title.replace(/\s+/gu, ' '))).toEqual([
        'Mowgli’s Brothers',
        'KAA’S HUNTING',
        'The White Seal',
      ]);
      expect(book.flatMap((c) => c.paragraphs)).toEqual([prose(1), prose(2), prose(3)]);
    });

    it('does not take a title page line equal to a contents entry as a heading', async () => {
      const body = [
        'The White Seal',
        'by Rudyard Kipling',
        jungleContents,
        'Mowgli’s Brothers',
        prose(1),
        'Kaa’s Hunting',
        prose(2),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['Mowgli’s Brothers', 'Kaa’s Hunting']);
      expect(book.flatMap((c) => c.paragraphs)).toEqual([prose(1), prose(2)]);
    });

    it('never uses the entries of a list of illustrations as chapter titles', async () => {
      const body = [
        'ILLUSTRATIONS',
        'The Harbour\nThe Wall\nThe Lamp',
        'CHAPTER I',
        prose(1),
        'The Harbour',
        prose(2),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['CHAPTER I']);
      expect(book[0].paragraphs).toEqual([prose(1), 'The Harbour', prose(2)]);
    });

    it('ends a contents at an ILLUSTRATIONS line directly after it and removes both lists', async () => {
      const body = [
        'CONTENTS',
        'CHAPTER I. The Arrival\nCHAPTER II. The Storm\nCHAPTER III. The Leaving',
        'ILLUSTRATIONS',
        'The Harbour\nThe Wall\nThe Lamp',
        'CHAPTER I',
        'The Arrival',
        prose(1),
        'CHAPTER II',
        'The Storm',
        prose(2),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['CHAPTER I: The Arrival', 'CHAPTER II: The Storm']);
      expect(book.flatMap((c) => c.paragraphs)).toEqual([prose(1), prose(2)]);
    });

    it('treats "TABLE DES MATIÈRES" like CONTENTS', async () => {
      const body = [
        'TABLE DES MATIÈRES',
        'Chapitre I. Le départ\nChapitre II. La tempête\nChapitre III. Le retour',
        'Chapitre I',
        'Le départ',
        prose(1),
        'Chapitre II',
        'La tempête',
        prose(2),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['Chapitre I: Le départ', 'Chapitre II: La tempête']);
      expect(book.flatMap((c) => c.paragraphs)).toEqual([prose(1), prose(2)]);
    });

    it('removes a block of lines that all end in a page number, with no CONTENTS line', async () => {
      const listing = 'Preface          vii\nThe Life of Scyld      1\nThe Feast      12';
      expect(await paragraphsOf([prose(1), listing, prose(2)].join('\n\n'))).toEqual([prose(1), prose(2)]);
    });

    it('keeps a block where only some lines end in a page number', async () => {
      const mixed = 'Preface          vii\nA line with no number at the end';
      expect(await paragraphsOf([prose(1), mixed, prose(2)].join('\n\n'))).toEqual([
        prose(1),
        'Preface vii A line with no number at the end',
        prose(2),
      ]);
    });
  });

  describe('title page', () => {
    it('drops short non-sentence lines before the first heading', async () => {
      const body = [
        'PRIDE AND PREJUDICE',
        'by Jane Austen,',
        'with a Preface by George Saintsbury',
        'CHAPTER I',
        prose(1),
      ].join('\n\n');
      expect(await chaptersOf(body)).toEqual([{ title: 'CHAPTER I', paragraphs: [prose(1)] }]);
    });

    it('drops leading title lines but keeps the rest when there are no headings', async () => {
      const body = ['PRIDE AND PREJUDICE', 'by Jane Austen,', prose(1), prose(2)].join('\n\n');
      expect(await chaptersOf(body)).toEqual([{ title: 'The Quiet Harbour', paragraphs: [prose(1), prose(2)] }]);
    });
  });

  describe('THE END', () => {
    for (const end of ['THE END', 'Finis.']) {
      it(`cuts the book at "${end}" when only a little follows`, async () => {
        const body = ['CHAPTER I', prose(1), prose(2), prose(3), prose(4), end, 'Also by the same author.'].join('\n\n');
        expect(await chaptersOf(body)).toEqual([
          { title: 'CHAPTER I', paragraphs: [prose(1), prose(2), prose(3), prose(4)] },
        ]);
      });

      it(`keeps everything around "${end}" when a lot follows`, async () => {
        const body = ['CHAPTER I', prose(1), end, prose(2), prose(3), prose(4)].join('\n\n');
        expect((await chaptersOf(body))[0].paragraphs).toEqual([prose(1), end, prose(2), prose(3), prose(4)]);
      });
    }
  });

  describe('all-caps tales', () => {
    it('splits a book with no headings into tales that start with an all-caps line', async () => {
      const body = [
        'THE GOLDEN BIRD',
        prose(1),
        prose(2),
        'THE FROG PRINCE',
        prose(3),
        'HANSEL AND GRETEL',
        prose(4),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book).toEqual([
        { title: 'THE GOLDEN BIRD', paragraphs: [prose(1), prose(2)] },
        { title: 'THE FROG PRINCE', paragraphs: [prose(3)] },
        { title: 'HANSEL AND GRETEL', paragraphs: [prose(4)] },
      ]);
    });

    it('stays one chapter with only two such lines', async () => {
      const body = ['THE GOLDEN BIRD', prose(1), 'THE FROG PRINCE', prose(2)].join('\n\n');
      const book = await chaptersOf(body);
      expect(book).toHaveLength(1);
      expect(book[0].title).toBe('The Quiet Harbour');
      expect(book[0].paragraphs).toContain('THE FROG PRINCE');
    });
  });

  describe('non-English and spaced headings', () => {
    it('reads "Chapitre I Monsieur Myriel" as "Chapitre I: Monsieur Myriel"', async () => {
      expect(await titlesOf(`Chapitre I Monsieur Myriel\n\n${prose(1)}`)).toEqual(['Chapitre I: Monsieur Myriel']);
    });

    it('reads "Livre deuxième--La chute" as "Livre deuxième: La chute"', async () => {
      expect(await titlesOf(`Livre deuxième--La chute\n\n${prose(1)}`)).toEqual(['Livre deuxième: La chute']);
    });

    it('reads German and Spanish chapter headings', async () => {
      const body = `Kapitel 3\n\n${prose(1)}\n\nCapítulo II\n\n${prose(2)}`;
      expect(await titlesOf(body)).toEqual(['Kapitel 3', 'Capítulo II']);
    });

    it('reads English "CHAPTER I The Period" (no separator) as "CHAPTER I: The Period"', async () => {
      expect(await titlesOf(`CHAPTER I The Period\n\n${prose(1)}`)).toEqual(['CHAPTER I: The Period']);
    });
  });

  describe('illustration brackets', () => {
    it('keeps a chapter heading printed inside an illustration bracket', async () => {
      const body = `[Illustration: ·PRIDE AND PREJUDICE·\n\n\n\nChapter I.]\n\n${prose(1)}`;
      expect(await chaptersOf(body)).toEqual([{ title: 'Chapter I', paragraphs: [prose(1)] }]);
    });

    it('drops a caption left after "[Illustration: ]" at the start of a line', async () => {
      const body = `${prose(1)}\n\n[Illustration: ] HOMER INVOKING THE MUSE\n\n${prose(2)}`;
      expect(await paragraphsOf(body)).toEqual([prose(1), prose(2)]);
    });

    it('removes only the bracket for an illustration in the middle of a paragraph', async () => {
      expect(await paragraphsOf('The old boat [Illustration: A boat] sailed on slowly.')).toEqual([
        'The old boat sailed on slowly.',
      ]);
    });
  });

  describe('contents gaps found in review', () => {
    it('removes a contents list with one entry per block and repeated chapter numbers', async () => {
      const body = [
        'CONTENTS',
        'PART I',
        'CHAPTER I',
        'CHAPTER II',
        'PART II',
        'CHAPTER I',
        'CHAPTER II',
        'TRANSLATOR’S PREFACE',
        prose(0),
        'PART I',
        'CHAPTER I',
        prose(1),
        'CHAPTER II',
        prose(2),
        'PART II',
        'CHAPTER I',
        prose(3),
      ].join('\n\n');
      expect(await titlesOf(body)).toEqual([
        'TRANSLATOR’S PREFACE',
        'PART I · CHAPTER I',
        'PART I · CHAPTER II',
        'PART II · CHAPTER I',
      ]);
    });

    it('keeps a first chapter title that follows a list of illustrations', async () => {
      const body = [
        'CONTENTS',
        'Arrival\nStorm\nLeaving',
        'ILLUSTRATIONS',
        'The Harbour\nThe Wall\nThe Lamp',
        'Arrival',
        prose(1),
        'Storm',
        prose(2),
        'Leaving',
        prose(3),
      ].join('\n\n');
      expect(await titlesOf(body)).toEqual(['Arrival', 'Storm', 'Leaving']);
    });

    it('titles a chapter from the contents with single spaces', async () => {
      const body = ['Contents', 'The White Seal\nLukannon\nKaa’s Hunting', 'The   White Seal', prose(1), 'Lukannon', prose(2)].join(
        '\n\n',
      );
      expect(await titlesOf(body)).toEqual(['The White Seal', 'Lukannon']);
    });
  });
});

describe('review blockers (7 Dec 2026)', () => {
  const chaptersOf = async (body: string) => (await cleanGutenberg(file(body), 1)).chapters;
  const titlesOf = async (body: string): Promise<string[]> => (await chaptersOf(body)).map((c) => c.title);
  const textOf = async (body: string): Promise<string> =>
    (await chaptersOf(body)).flatMap((c) => c.paragraphs).join('\n');

  const travel =
    'It was a fine morning in the village when the travellers set out on their long\n' +
    'journey, and the road wound away before them through the green fields.';
  const travelText =
    'It was a fine morning in the village when the travellers set out on their long journey, and the road wound away before them through the green fields.';
  const chapter = (numeral: string): string => `CHAPTER ${numeral}\n\n${travel}\n\n${travel}`;

  /** A wrapped paragraph of prose with `words` words, lines about 70 characters wide. */
  const wrapped = (tag: string, words: number): string => {
    const all = Array.from({ length: words }, (_, i) => (i === 0 ? tag : 'water'));
    const lines: string[] = [];
    let line = '';
    for (const word of all) {
      if (line !== '' && line.length + word.length + 1 > 70) {
        lines.push(line);
        line = word;
      } else line = line === '' ? word : `${line} ${word}`;
    }
    lines.push(`${line}.`);
    return lines.join('\n');
  };
  const wrappedParagraphs = (tag: string, count: number, words = 60): string[] =>
    Array.from({ length: count }, (_, i) => wrapped(`${tag}${i + 1}`, words));

  describe('footnote sections stop at the next chapter', () => {
    it('keeps every chapter when one chapter ends with a FOOTNOTES section', async () => {
      const body = [
        chapter('I'),
        `${chapter('II')}\n\nFOOTNOTES:\n\n[1] A note about the village.`,
        chapter('III'),
        chapter('IV'),
        chapter('V'),
      ].join('\n\n');
      const book = await chaptersOf(body);
      expect(book.map((c) => c.title)).toEqual(['CHAPTER I', 'CHAPTER II', 'CHAPTER III', 'CHAPTER IV', 'CHAPTER V']);
      for (const c of book) expect(c.paragraphs).toEqual([travelText, travelText]);
      expect(await textOf(body)).not.toContain('A note about the village');
    });

    it('keeps every chapter when notes follow two different chapters', async () => {
      const body = [
        chapter('I'),
        `${chapter('II')}\n\nFOOTNOTES:\n\n[1] First note about the village.`,
        chapter('III'),
        `${chapter('IV')}\n\nFOOTNOTES:\n\n[2] Second note about the river.`,
        chapter('V'),
      ].join('\n\n');
      expect(await titlesOf(body)).toEqual(['CHAPTER I', 'CHAPTER II', 'CHAPTER III', 'CHAPTER IV', 'CHAPTER V']);
      const text = await textOf(body);
      expect(text).not.toContain('First note');
      expect(text).not.toContain('Second note');
    });
  });

  describe('THE END followed by a second work', () => {
    const firstWork = ['I', 'II', 'III', 'IV'].flatMap((n) => [`CHAPTER ${n}`, ...wrappedParagraphs(`first${n}x`, 40)]);

    it('keeps a second work of more than 1,000 words of prose after THE END', async () => {
      const second = wrappedParagraphs('civil', 20); // 1,200 words, under 15% of the book
      const body = [...firstWork, 'THE END', 'ON THE DUTY OF CIVIL DISOBEDIENCE', ...second].join('\n\n');
      const text = await textOf(body);
      expect(text).toContain('civil1 water');
      expect(text).toContain('civil20 water');
      expect(text).toContain('THE END');
      expect((await titlesOf(body)).length).toBeGreaterThan(0);
    });

    it('still cuts the book at THE END when only a short advert follows', async () => {
      const advert = ['Also by the same author.', 'Novels\nStories\nEssays', 'Buy these books at your local bookshop today.'];
      const body = [...firstWork, 'THE END', ...advert].join('\n\n');
      const text = await textOf(body);
      expect(text).toContain('firstIVx40 water');
      expect(text).not.toContain('THE END');
      expect(text).not.toContain('Also by the same author');
      expect(text).not.toContain('bookshop');
    });
  });

  describe('contents lists whose text does not open with prose', () => {
    const stanza = [
      'Of Man’s first disobedience, and the fruit',
      'Of that forbidden tree whose mortal taste',
      'Brought death into the World, and all our woe,',
      'With loss of Eden, till one greater Man',
      'Restore us, and regain the blissful seat,',
    ].join('\n');
    const stanzaLines = stanza.split('\n').map((line) => line.replace(/\s+/gu, ' '));
    const book = (title: string): string => `${title}\n\n${stanza}\n\n${stanza}\n\n${stanza}`;

    it('keeps a verse book whose books are listed in the contents', async () => {
      const body = [
        'PARADISE LOST',
        'by John Milton',
        'CONTENTS\nBOOK I.\nBOOK II.\nBOOK III.',
        book('BOOK I.'),
        book('BOOK II.'),
        book('BOOK III.'),
      ].join('\n\n');
      const result = await chaptersOf(body);
      expect(result.map((c) => c.title)).toEqual(['BOOK I', 'BOOK II', 'BOOK III']);
      for (const c of result) {
        expect(c.paragraphs).toHaveLength(3);
        expect(c.paragraphs[0]).toBe(stanzaLines.join(' '));
      }
    });

    it('still finds the books of a verse book with no contents', async () => {
      const body = ['PARADISE LOST', 'by John Milton', book('BOOK I.'), book('BOOK II.'), book('BOOK III.')].join('\n\n');
      const result = await chaptersOf(body);
      expect(result.map((c) => c.title)).toEqual(['BOOK I', 'BOOK II', 'BOOK III']);
      expect(result[0].paragraphs).toHaveLength(3);
    });

    it('keeps the stanzas of poems listed with dot leaders and page numbers', async () => {
      const rain = [
        'The rain is falling all around,',
        'It falls on field and tree,',
        'It rains on the umbrellas here,',
        'And on the ships at sea.',
      ].join('\n');
      const poem = (numeral: string, name: string): string => `${numeral}.\n\n${name}.\n\n${rain}\n\n${rain}`;
      const body = [
        'POEMS',
        'by A Poet',
        'CONTENTS\n\nI. The Rainy Day ..... 3\nII. The Wind ..... 5\nIII. The Moon ..... 7',
        poem('I', 'THE RAINY DAY'),
        poem('II', 'THE WIND'),
        poem('III', 'THE MOON'),
      ].join('\n\n');
      const result = await chaptersOf(body);
      expect(result).toHaveLength(3);
      expect(result.map((c) => c.title)).toEqual(['I: THE RAINY DAY.', 'II: THE WIND.', 'III: THE MOON.']);
      for (const c of result) {
        expect(c.paragraphs).toEqual([rain.replace(/\n/gu, ' '), rain.replace(/\n/gu, ' ')]);
      }
    });

    it('keeps a chapter whose verse epigraph comes before its prose', async () => {
      const body = [
        'THE TALE',
        'CONTENTS\nCHAPTER I.\nCHAPTER II.\nCHAPTER III.',
        'CHAPTER I.',
        'Lay a garland on my hearse\nOf the dismal yew;',
        '—The Maid’s Tragedy.',
        travel,
        travel,
        chapter('II').replace('CHAPTER II', 'CHAPTER II.'),
        chapter('III').replace('CHAPTER III', 'CHAPTER III.'),
      ].join('\n\n');
      const result = await chaptersOf(body);
      expect(result.map((c) => c.title)).toEqual(['CHAPTER I', 'CHAPTER II', 'CHAPTER III']);
      expect(result[0].paragraphs).toEqual([
        'Lay a garland on my hearse Of the dismal yew;',
        '—The Maid’s Tragedy.',
        travelText,
        travelText,
      ]);
      expect(result[1].paragraphs).toEqual([travelText, travelText]);
    });

    it('keeps letters whose address and date come before the prose, with plain titles', async () => {
      const letter = (n: number): string =>
        [
          `Letter ${n}`,
          '_To Mrs. Saville, England._',
          'St. Petersburgh, Dec. 11th, 17—.',
          `${travel} Letter ${n} ends here.`,
        ].join('\n\n');
      const body = [
        'FRANKENSTEIN',
        'CONTENTS\nLetter 1\nLetter 2\nLetter 3\nLetter 4',
        letter(1),
        letter(2),
        letter(3),
        letter(4),
      ].join('\n\n');
      const result = await chaptersOf(body);
      expect(result.map((c) => c.title)).toEqual(['Letter 1', 'Letter 2', 'Letter 3', 'Letter 4']);
      for (const c of result) {
        expect(c.paragraphs[0]).toBe('To Mrs. Saville, England.');
        expect(c.paragraphs[1]).toBe('St. Petersburgh, Dec. 11th, 17—.');
        expect(c.paragraphs).toHaveLength(3);
      }
    });
  });

  describe('lists that are kept or removed by position', () => {
    it('removes a contents list at the end of a book (TABLE DES MATIÈRES)', async () => {
      const body = [
        'Chapitre I',
        ...wrappedParagraphs('un', 3),
        'Chapitre II',
        ...wrappedParagraphs('deux', 3),
        'Chapitre III',
        ...wrappedParagraphs('trois', 3),
        'TABLE DES MATIÈRES',
        'Chapitre I. Le départ\nChapitre II. La tempête\nChapitre III. Le retour',
      ].join('\n\n');
      const result = await chaptersOf(body);
      expect(result.map((c) => c.title)).toEqual(['Chapitre I', 'Chapitre II', 'Chapitre III']);
      const text = await textOf(body);
      expect(text).not.toContain('Le départ');
      expect(text).not.toContain('TABLE DES MATIÈRES');
    });

    it('keeps a list near the front that runs to the end without finding the text', async () => {
      const body = ['CONTENTS', 'Alpha\nBeta\nGamma', 'Delta', 'Epsilon', 'Zeta'].join('\n\n');
      const text = await textOf(body);
      expect(text).toContain('Alpha Beta Gamma');
    });

    it('keeps a list that is over 2,000 words and over 10% of the book', async () => {
      const entries = Array.from({ length: 300 }, (_, i) => `Entry${i} of the long list of things`);
      const body = [
        'CONTENTS',
        entries.slice(0, 3).join('\n'),
        ...entries.slice(3),
        ...wrappedParagraphs('tail', 2, 30),
      ].join('\n\n');
      const text = await textOf(body);
      expect(text).toContain('Entry150 of the long list of things');
      expect(text).toContain('tail2 water');
    });

    it('removes a short list at the front of the same shape', async () => {
      const entries = Array.from({ length: 20 }, (_, i) => `Entry${i} of the short list`);
      const body = ['CONTENTS', entries.slice(0, 3).join('\n'), ...entries.slice(3), ...wrappedParagraphs('tail', 2, 30)].join(
        '\n\n',
      );
      const text = await textOf(body);
      expect(text).not.toContain('Entry10');
      expect(text).toContain('tail2 water');
    });
  });
});
