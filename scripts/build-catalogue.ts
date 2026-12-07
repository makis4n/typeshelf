/**
 * Builds `public/catalogue.json`, the list of Project Gutenberg books the
 * library searches, from Gutenberg's weekly `pg_catalog.csv`.
 *
 *   node scripts/build-catalogue.ts             downloads the CSV (about 21 MB)
 *   node scripts/build-catalogue.ts <file.csv>  uses a copy on disk
 *
 * Gutenberg offers this file for exactly this use and asks that nobody crawl
 * its website instead. It changes weekly, so there is no point running this
 * more often than that. The output is not committed: the deploy builds it.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseCatalogue, toCatalogueFile } from '../src/gutenberg/catalogue.ts';

const CATALOGUE_URL = 'https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv';
const USER_AGENT = 'typeshelf-catalogue/1 (+https://github.com/makis4n/typeshelf)';
const OUTPUT = fileURLToPath(new URL('../public/catalogue.json', import.meta.url));

async function readCsv(path: string | undefined): Promise<string> {
  if (path !== undefined) return readFile(path, 'utf8');
  const response = await fetch(CATALOGUE_URL, { headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`${CATALOGUE_URL} answered ${response.status}`);
  return response.text();
}

const entries = parseCatalogue(await readCsv(process.argv[2]));
// A short list means the CSV changed shape; serving it would hide most books.
if (entries.length < 50_000) throw new Error(`only ${entries.length} texts in the catalogue; refusing to write it`);
const json = JSON.stringify(toCatalogueFile(entries));
await writeFile(OUTPUT, json);
console.log(`Wrote ${entries.length} books (${(json.length / 1e6).toFixed(1)} MB) to ${OUTPUT}`);
