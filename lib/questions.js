// Parses questions.csv. Columns: type, category, question, answer
// type is one of: main, faceoff, tiebreak
// Optional columns: difficulty (Easy/Medium/Hard), audio (file in public/audio) + duration (seconds)
// for "Name That Song" clips. A clip with no answer yet is skipped.
// image (file in public/img/movies) + group for "Name That Movie" screenshots. Screenshots
// that share a group (the same movie) never both come up in one game.

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const TYPES = new Set(['main', 'faceoff', 'tiebreak']);

function parseQuestionsCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name) => header.indexOf(name);
  const iType = idx('type'), iCat = idx('category'), iQ = idx('question'), iA = idx('answer'), iD = idx('difficulty'), iAu = idx('audio'), iDur = idx('duration'), iArt = idx('artist'), iImg = idx('image'), iGrp = idx('group');
  if (iQ < 0 || iA < 0) throw new Error('questions.csv needs "question" and "answer" columns');
  const out = [];
  const seen = new Set();
  for (const r of rows.slice(1)) {
    const type = (iType >= 0 ? r[iType] : 'main').trim().toLowerCase() || 'main';
    const category = (iCat >= 0 ? r[iCat] : '').trim() || 'General Knowledge';
    const question = (r[iQ] || '').trim();
    const answer = (r[iA] || '').trim();
    const raw = (iD >= 0 ? r[iD] || '' : '').trim().toLowerCase();
    const difficulty = raw.startsWith('e') ? 'Easy' : raw.startsWith('h') ? 'Hard' : raw.startsWith('m') ? 'Medium' : '';
    const audio = (iAu >= 0 ? r[iAu] || '' : '').trim();
    const duration = parseFloat(iDur >= 0 ? r[iDur] : '') || 0;
    if (!question || !TYPES.has(type)) continue;
    const image = (iImg >= 0 ? r[iImg] || '' : '').trim();
    if (audio && (!answer || !/^[\w.-]+$/.test(audio))) continue;
    if (image && (!answer || !/^[\w.-]+$/.test(image))) continue;
    const media = audio || image;
    let id = media ? `${type}|${category}|${media}` : `${type}|${category}|${question}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const q = { id, type, category, question, answer, difficulty };
    if (audio) Object.assign(q, { audio, duration: duration || 10, artist: (iArt >= 0 ? r[iArt] || '' : '').trim() });
    if (image) {
      const group = (iGrp >= 0 ? r[iGrp] || '' : '').trim() || answer;
      Object.assign(q, { image, group: group.toLowerCase().replace(/[^a-z0-9]/g, '') });
    }
    out.push(q);
  }
  return out;
}

module.exports = { parseCsv, parseQuestionsCsv };
