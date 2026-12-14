import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const { stations } = JSON.parse(readFileSync(new URL('data/stations.json', root), 'utf8'));

test('every station recording exists and is credited, and no file is orphaned', () => {
  const used = new Set();
  for (const s of stations.filter((x) => x.recording)) {
    const r = s.recording;
    for (const k of ['url', 'page', 'what', 'license', 'author', 'source']) assert.ok(r[k], `${s.id}: recording.${k} missing`);
    assert.ok(existsSync(new URL(r.url, root)), `${s.id}: ${r.url} not found`);
    used.add(r.url);
  }
  const files = readdirSync(new URL('audio/stations/', root)).map((f) => `audio/stations/${f}`);
  assert.deepEqual(files.filter((f) => !used.has(f)), [], 'files no station uses');
});
