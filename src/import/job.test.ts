import { strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { ImportError } from './errors';
import { parseBook } from './index';
import { runJob } from './job';

const START = '*** START OF THE PROJECT GUTENBERG EBOOK X ***';
const END = '*** END OF THE PROJECT GUTENBERG EBOOK X ***';
const raw = (body: string): string => `Title: The Quiet Harbour\n\nAuthor: Jane Example\n\n${START}\n\n${body}\n\n${END}\n`;
const job = (text: string) => runJob({ gutenberg: 7, bytes: strToU8(text) });

describe('runJob with a Gutenberg text', () => {
  it('cleans it into a book', async () => {
    const book = await job(raw('CHAPTER I\n\nThe tide  went\nout.\n\nCHAPTER II\n\nIt came back.'));
    expect(book).toMatchObject({
      id: 'gutenberg:7',
      title: 'The Quiet Harbour',
      author: 'Jane Example',
      source: 'gutenberg',
    });
    expect(book.chapters.map((chapter) => chapter.paragraphs)).toEqual([['The tide went out.'], ['It came back.']]);
  });

  it('rejects a text with no start marker as unreadable', async () => {
    const failure = job('Just some words.\n');
    await expect(failure).rejects.toBeInstanceOf(ImportError);
    await expect(failure).rejects.toMatchObject({ code: 'unreadable' });
  });

  it.each([
    ['an empty body', ''],
    ['only scene breaks', '* * *\n\n----'],
  ])('rejects %s as empty', async (_name, body) => {
    const failure = job(raw(body));
    await expect(failure).rejects.toBeInstanceOf(ImportError);
    await expect(failure).rejects.toMatchObject({ code: 'empty' });
  });

  it('rejects an empty download as unreadable', async () => {
    await expect(job('')).rejects.toMatchObject({ code: 'unreadable' });
  });
});

describe('runJob with a picked file', () => {
  it('still parses it as the reader\'s own book', async () => {
    const file = { name: 'tide.txt', bytes: strToU8('The tide went out.') };
    const book = await runJob(file);
    expect(book).toEqual(await parseBook(file));
    expect(book.id).toMatch(/^import:/);
  });
});
