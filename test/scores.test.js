/* ============================================================
   SCOREBOARD tests — sanitization, ranking, persistence
   Run with:  npm test
   ============================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  sanitizeName, sanitizeBird, sanitizeCharacter, recordScore, loadScores, saveScores,
  BOARD_SIZE, MAX_NAME, isValidEntry,
} from '../scores.js';

// ============================================================
describe('sanitizeName', () => {
  test('plain names pass through (trimmed)', () => {
    assert.equal(sanitizeName('Bob'), 'Bob');
    assert.equal(sanitizeName('  Bob  '), 'Bob');
  });

  test('strips angle brackets (defense in depth)', () => {
    // brackets removed, everything else (incl. the slash in </b>) kept
    assert.equal(sanitizeName('<b>Bob</b>'), 'bBob/b');
    assert.equal(sanitizeName('<script>x</script>'), 'scriptx/script');
    // no angle bracket can ever survive into storage
    assert.ok(!sanitizeName('<a href="x">click</a>').includes('<'));
    assert.ok(!sanitizeName('<a href="x">click</a>').includes('>'));
  });

  test('strips control characters', () => {
    assert.equal(sanitizeName('Bob\u0000\u001f'), 'Bob');
    assert.equal(sanitizeName('Bo\to\nb'), 'Boob'); // tab/newline removed, letters kept
  });

  test('collapses whitespace runs', () => {
    assert.equal(sanitizeName('A   B  C'), 'A B C');
  });

  test('caps at 20 code points', () => {
    const long = 'ABCDEFGHIJKLMNOPQRSTUVWX'; // 24 chars
    assert.equal(sanitizeName(long), 'ABCDEFGHIJKLMNOPQRST');
    assert.equal(Array.from(sanitizeName(long)).length, MAX_NAME);
  });

  test('cap is code-point safe (emoji not split)', () => {
    const result = sanitizeName('🦆'.repeat(25));
    assert.equal(Array.from(result).length, MAX_NAME);
    assert.ok(result.startsWith('🦆'));
  });

  test('rejects non-strings and empties', () => {
    assert.equal(sanitizeName(null), '');
    assert.equal(sanitizeName(42), '');
    assert.equal(sanitizeName({}), '');
    assert.equal(sanitizeName('   '), '');
    assert.equal(sanitizeName('<<<>>>'), '');
  });
});

// ============================================================
describe('recordScore', () => {
  test('first entry ranks #1', () => {
    const { scores, rank } = recordScore([], 'Alice', 10);
    assert.equal(rank, 1);
    assert.deepEqual(scores, [{ name: 'Alice', score: 10 }]);
  });

  test('sorts descending and ranks correctly', () => {
    let board = [];
    board = recordScore(board, 'Alice', 10).scores;
    board = recordScore(board, 'Bob', 30).scores;
    board = recordScore(board, 'Carol', 20).scores;
    assert.deepEqual(board.map(e => e.name), ['Bob', 'Carol', 'Alice']);
    const { rank } = recordScore(board, 'Dave', 25);
    assert.equal(rank, 2); // between Bob(30) and Carol(20)
  });

  test('keeps only the top 10', () => {
    let board = [];
    for (let i = 1; i <= 15; i++) {
      board = recordScore(board, 'P' + i, i).scores;
    }
    assert.equal(board.length, BOARD_SIZE);
    assert.deepEqual(board.map(e => e.score), [15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
  });

  test('score that misses the board returns rank null', () => {
    let board = [];
    for (let i = 0; i < 10; i++) board = recordScore(board, 'Pro' + i, 100).scores;
    const { scores, rank } = recordScore(board, 'Noob', 1);
    assert.equal(rank, null);
    assert.equal(scores.length, 10);
    assert.equal(scores[0].name, 'Pro0');
  });

  test('ties keep submission order (earlier ranks higher)', () => {
    let board = [];
    board = recordScore(board, 'Early', 50).scores;
    board = recordScore(board, 'Late', 50).scores;
    assert.deepEqual(board.map(e => e.name), ['Early', 'Late']);
  });

  test('does not mutate the input array', () => {
    const input = [{ name: 'A', score: 5 }];
    recordScore(input, 'B', 10);
    assert.equal(input.length, 1);
  });
});

// ============================================================
describe('bird colors', () => {
  test('sanitizeBird keeps only valid hex fields, lowercased', () => {
    assert.deepEqual(
      sanitizeBird({ body: '#FFD23F', wing: '#f5a623', beak: '#f2762e' }),
      { body: '#ffd23f', wing: '#f5a623', beak: '#f2762e' }
    );
  });

  test('sanitizeBird drops invalid fields, keeps valid ones', () => {
    assert.deepEqual(
      sanitizeBird({ body: '#4aa8e8', wing: '<script>', beak: 'red', extra: 'x' }),
      { body: '#4aa8e8' }
    );
  });

  test('sanitizeBird rejects junk', () => {
    assert.equal(sanitizeBird(null), undefined);
    assert.equal(sanitizeBird(undefined), undefined);
    assert.equal(sanitizeBird('red'), undefined);
    assert.equal(sanitizeBird(['#ffd23f']), undefined);
    assert.equal(sanitizeBird({}), undefined);
    assert.equal(sanitizeBird({ body: '#12345' }), undefined);    // 5 digits
    assert.equal(sanitizeBird({ body: '#1234567' }), undefined);  // 7 digits
    assert.equal(sanitizeBird({ body: 'rgb(1,2,3)' }), undefined);
    assert.equal(sanitizeBird({ body: 42 }), undefined);
  });

  test('recordScore stores the bird with the entry', () => {
    const bird = { body: '#e84a4a', wing: '#c03030', beak: '#f2a02e' };
    const { scores, rank } = recordScore([], 'Flapper', 10, bird);
    assert.equal(rank, 1);
    assert.deepEqual(scores[0], { name: 'Flapper', score: 10, bird });
  });

  test('recordScore without bird keeps entries legacy-shaped', () => {
    const { scores } = recordScore([], 'OldTimer', 5);
    assert.deepEqual(scores[0], { name: 'OldTimer', score: 5 });
    assert.equal('bird' in scores[0], false);
  });

  test('isValidEntry: bird must be an object when present', () => {
    assert.ok(isValidEntry({ name: 'A', score: 1, bird: { body: '#ffd23f' } }));
    assert.ok(isValidEntry({ name: 'A', score: 1 }));                    // legacy
    assert.ok(!isValidEntry({ name: 'A', score: 1, bird: 'red' }));      // string
    assert.ok(!isValidEntry({ name: 'A', score: 1, bird: ['#ffd23f'] })); // array
    assert.ok(!isValidEntry({ name: 'A', score: 1, bird: 42 }));
  });
});

// ============================================================
describe('character', () => {
  test('sanitizeCharacter accepts only known characters', () => {
    assert.equal(sanitizeCharacter('bird'), 'bird');
    assert.equal(sanitizeCharacter('helicopter'), 'helicopter');
    assert.equal(sanitizeCharacter('dragon'), 'bird', 'unknown defaults to bird');
    assert.equal(sanitizeCharacter(null), 'bird');
    assert.equal(sanitizeCharacter(undefined), 'bird');
    assert.equal(sanitizeCharacter(42), 'bird');
    assert.equal(sanitizeCharacter('Helicopter'), 'bird', 'case-sensitive');
  });

  test('recordScore stores the character with the entry', () => {
    const { scores, rank } = recordScore([], 'Chopper', 10, undefined, 'helicopter');
    assert.equal(rank, 1);
    assert.deepEqual(scores[0], { name: 'Chopper', score: 10, character: 'helicopter' });
  });

  test('recordScore without character stays legacy-shaped', () => {
    const { scores } = recordScore([], 'OldTimer', 5, { body: '#ffd23f' });
    assert.deepEqual(scores[0], { name: 'OldTimer', score: 5, bird: { body: '#ffd23f' } });
    assert.equal('character' in scores[0], false);
  });

  test('isValidEntry tolerates a character field', () => {
    assert.ok(isValidEntry({ name: 'A', score: 1, character: 'helicopter' }));
    assert.ok(isValidEntry({ name: 'A', score: 1, character: 'bird' }));
  });
});

// ============================================================
describe('persistence', () => {
  async function withTempFile(fn) {
    const dir = await mkdtemp(path.join(tmpdir(), 'flappy-scores-'));
    const file = path.join(dir, 'scores.json');
    try {
      await fn(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test('save → load round trip', async () => {
    await withTempFile(async (file) => {
      const board = [{ name: 'Alice', score: 10 }, { name: 'Bob', score: 5 }];
      await saveScores(file, board);
      const loaded = await loadScores(file);
      assert.deepEqual(loaded, board);
      // and the file is valid, pretty JSON on disk
      const raw = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(raw, board);
    });
  });

  test('missing file loads as empty board', async () => {
    await withTempFile(async (file) => {
      const loaded = await loadScores(file); // never written
      assert.deepEqual(loaded, []);
    });
  });

  test('corrupt file loads as empty board (and gets replaced on next save)', async () => {
    await withTempFile(async (file) => {
      await writeFile(file, '{{{ not json', 'utf8');
      assert.deepEqual(await loadScores(file), []);
      await saveScores(file, [{ name: 'Reborn', score: 1 }]);
      assert.deepEqual(await loadScores(file), [{ name: 'Reborn', score: 1 }]);
    });
  });

  test('invalid entries are filtered on load', async () => {
    await withTempFile(async (file) => {
      await writeFile(file, JSON.stringify([
        { name: 'Good', score: 10 },
        { name: 'Bad' },                 // no score
        { score: 5 },                    // no name
        { name: 'Neg', score: -1 },      // negative
        { name: 'Float', score: 1.5 },   // non-integer
        null,
      ]), 'utf8');
      const loaded = await loadScores(file);
      assert.deepEqual(loaded, [{ name: 'Good', score: 10 }]);
    });
  });

  test('save → load round trip preserves bird colors', async () => {
    await withTempFile(async (file) => {
      const board = [{
        name: 'Flapper', score: 10,
        bird: { body: '#e84a4a', wing: '#c03030', beak: '#f2a02e' },
      }];
      await saveScores(file, board);
      assert.deepEqual(await loadScores(file), board);
    });
  });

  test('junk bird data in a file is repaired on load', async () => {
    await withTempFile(async (file) => {
      await writeFile(file, JSON.stringify([
        { name: 'Clean',  score: 5, bird: { body: '#FFD23F', wing: 'oops' } },
        { name: 'Junk',   score: 3, bird: { body: '<script>alert(1)</script>' } },
        { name: 'Legacy', score: 1 },
      ]), 'utf8');
      const loaded = await loadScores(file);
      assert.deepEqual(loaded, [
        { name: 'Clean',  score: 5, bird: { body: '#ffd23f' } }, // junk wing dropped, hex lowercased
        { name: 'Junk',   score: 3 },                            // invalid bird removed entirely
        { name: 'Legacy', score: 1 },                            // pre-bird entries untouched
      ]);
    });
  });

  test('concurrent saves serialize without corruption', async () => {
    await withTempFile(async (file) => {
      const boards = Array.from({ length: 10 }, (_, i) =>
        Array.from({ length: 5 }, (_, j) => ({ name: `P${i}-${j}`, score: i * 10 + j })));
      await Promise.all(boards.map(b => saveScores(file, b)));
      const loaded = await loadScores(file);
      // whichever board won, the file must be one complete, valid board
      assert.equal(loaded.length, 5);
      assert.ok(loaded.every(isValidEntry));
      const names = loaded.map(e => e.name);
      assert.ok(names.every(n => n.startsWith('P' + names[0].split('-')[0][1])));
    });
  });
});
