const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parseQuestionsCsv } = require('../lib/questions');

test('parses quoted fields and skips blanks', () => {
  const qs = parseQuestionsCsv('type,category,question,answer\nmain,Geo,"Hello, world?","A ""b"""\n\nfaceoff,X,Q2,A2\nbad,X,Q3,A3\n');
  assert.equal(qs.length, 2);
  assert.equal(qs[0].question, 'Hello, world?');
  assert.equal(qs[0].answer, 'A "b"');
  assert.equal(qs[1].type, 'faceoff');
});

test('bundled questions.csv loads', () => {
  const qs = parseQuestionsCsv(fs.readFileSync(path.join(__dirname, '..', 'questions.csv'), 'utf8'));
  const main = qs.filter((q) => q.type === 'main');
  assert.ok(main.length > 0, 'needs main questions');
  assert.ok(qs.filter((q) => q.type === 'faceoff').length > 0, 'needs face-off questions');
});

test('reads difficulty', () => {
  const qs = parseQuestionsCsv('type,category,question,answer,difficulty\nmain,G,Q1,A,Hard\nmain,G,Q2,A,\n');
  assert.equal(qs[0].difficulty, 'Hard');
  assert.equal(qs[1].difficulty, '');
});
