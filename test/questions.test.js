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

test('reads song clips and skips ones without an answer yet', () => {
  const csv = 'type,category,question,answer,difficulty,audio,duration\n'
    + 'main,Name That Song,What is the name of this song?,Song A,Easy,song-01.mp3,4.36\n'
    + 'main,Name That Song,What is the name of this song?,,Medium,song-02.mp3,11.36\n'
    + 'main,Name That Song,What is the name of this song?,Bad,Medium,../x.mp3,3\n'
    + 'main,G,Q1,A,,,\n';
  const qs = parseQuestionsCsv(csv);
  assert.equal(qs.length, 2);
  assert.equal(qs[0].audio, 'song-01.mp3');
  assert.equal(qs[0].duration, 4.36);
  assert.equal(qs[1].audio, undefined);
});

test('reads the artist for song clips', () => {
  const qs = parseQuestionsCsv('type,category,question,answer,difficulty,audio,duration,artist\nmain,Name That Song,What is the name of this song?,Dancing Queen,Easy,song-01.mp3,4,ABBA\n');
  assert.equal(qs[0].artist, 'ABBA');
});

test('reads movie screenshots and groups shots of the same movie', () => {
  const csv = 'type,category,question,answer,difficulty,audio,duration,artist,image,group\n'
    + 'main,Name That Movie,Which movie is this from?,Dune,Easy,,,,movie-01.jpg,dune\n'
    + 'main,Name That Movie,Which movie is this from?,Dune: Part Two,Hard,,,,movie-02.jpg,dune\n'
    + 'main,Name That Movie,Which movie is this from?,Shrek,Easy,,,,movie-03.jpg,\n'
    + 'main,Name That Movie,Which movie is this from?,,Easy,,,,movie-04.jpg,x\n'
    + 'main,Name That Movie,Which movie is this from?,Bad,Easy,,,,../x.jpg,x\n';
  const qs = parseQuestionsCsv(csv);
  assert.equal(qs.length, 3);
  assert.equal(qs[0].image, 'movie-01.jpg');
  assert.equal(qs[0].group, qs[1].group);
  assert.notEqual(qs[0].id, qs[1].id);
  assert.equal(qs[2].group, 'shrek');
});
