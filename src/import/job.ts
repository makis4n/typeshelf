/**
 * The work the background worker does: read a reader's own file, or clean the
 * raw text of a Project Gutenberg book. Both end in a `Book`.
 */

import type { Book } from '../book/types';
import { cleanGutenberg, GutenbergFormatError } from '../gutenberg/clean';
import { hasWords } from '../engine/text';
import { ImportError } from './errors';
import { parseBook, type PickedFile } from './index';
import { tidy } from './shape';

/** The raw text of a Gutenberg book, as the book service sends it. */
export interface GutenbergText {
  /** The Gutenberg ebook number. */
  gutenberg: number;
  bytes: Uint8Array;
}

export type ParseJob = PickedFile | GutenbergText;

async function cleanText({ gutenberg, bytes }: GutenbergText): Promise<Book> {
  let book: Book;
  try {
    book = await cleanGutenberg(new TextDecoder().decode(bytes), gutenberg);
  } catch (error) {
    if (error instanceof GutenbergFormatError) throw new ImportError('unreadable', error.message);
    throw error;
  }
  // The same paragraphs the typing engine keeps, so paragraph numbers in saved places mean the same in both.
  const chapters = book.chapters
    .map((chapter) => ({ title: tidy(chapter.title), paragraphs: chapter.paragraphs.map(tidy).filter(hasWords) }))
    .filter((chapter) => chapter.paragraphs.length > 0);
  if (chapters.length === 0) throw new ImportError('empty');
  return { ...book, chapters };
}

/** Does one job, on whichever thread it is called. */
export function runJob(job: ParseJob): Promise<Book> {
  return 'gutenberg' in job ? cleanText(job) : parseBook(job);
}
