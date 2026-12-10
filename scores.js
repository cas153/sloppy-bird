/* ============================================================
   SLOPPY BIRD — scoreboard storage
   ------------------------------------------------------------
   Pure, testable logic for the top-10 board:
     - sanitizeName():  backend-side name cleaning (never trust
       the client — control chars, angle brackets, whitespace
       collapsed, code-point-safe 20 char cap)
     - recordScore():   insert into the board, keep top 10,
       return rank (ties keep submission order — stable sort)
     - loadScores()/saveScores(): JSON file persistence with
       atomic write-to-temp + rename, serialized through a
       promise queue so concurrent saves can't interleave.

   Used by server.js; covered by test/scores.test.js.
   ============================================================ */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

export const BOARD_SIZE = 10;
export const MAX_NAME = 20;
export const MAX_SCORE = 100000; // sanity cap against absurd junk

/**
 * Clean an untrusted name for storage.
 * - strips control characters (including newlines/tabs/NUL)
 * - strips angle brackets (defense in depth; the client renders
 *   names with textContent, so stored data is never HTML)
 * - collapses whitespace, trims, NFKC-normalizes
 * - caps at MAX_NAME code points (emoji-safe)
 * @returns {string} '' when nothing usable remains
 */
export function sanitizeName(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned).slice(0, MAX_NAME).join('');
}

export function isValidEntry(e) {
  return !!e
    && typeof e.name === 'string'
    && Number.isInteger(e.score)
    && e.score >= 0;
}

/**
 * Insert {name, score} into the board, keep the top BOARD_SIZE.
 * @returns {{scores: Array<{name:string,score:number}>, rank: number|null}}
 *          rank is 1-based, or null when the entry missed the board.
 */
export function recordScore(entries, name, score) {
  const entry = { name, score };
  const next = [...entries, entry];
  next.sort((a, b) => b.score - a.score); // stable: equal scores keep submission order
  const idx = next.indexOf(entry); // identity — exact entry, not a duplicate
  return {
    scores: next.slice(0, BOARD_SIZE),
    rank: idx < BOARD_SIZE ? idx + 1 : null,
  };
}

/** Load the board from disk; any problem (missing/corrupt) → empty board. */
export async function loadScores(file) {
  try {
    const raw = await readFile(file, 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(isValidEntry).slice(0, BOARD_SIZE);
  } catch {
    return [];
  }
}

// Serialize writes through one promise chain so two saves can never
// interleave or half-write the file. Atomic via temp + rename.
let writeQueue = Promise.resolve();
export function saveScores(file, scores) {
  writeQueue = writeQueue.then(async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(scores, null, 2), 'utf8');
    await rename(tmp, file);
  });
  return writeQueue;
}
