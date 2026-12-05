// ARGES — TD3 Machine Readable Zone parser with OCR error correction (from IVAC Autofiller Pro v4.8).
//
// A passport MRZ carries check digits over its own data. That means an OCR
// misread is not just detectable but usually *correctable*: we search the small
// space of plausible character confusions until the check digit agrees.
//
// TD3 line 2 layout (0-indexed):
//   0-8   passport number      9   check(0-8)
//   10-12 nationality
//   13-18 date of birth YYMMDD 19  check(13-18)
//   20    sex
//   21-26 date of expiry YYMMDD 27 check(21-26)
//   28-41 personal number      42  check(28-41)
//   43    composite check over 0-9, 13-19, 21-42

// ── Check digit arithmetic ────────────────────────────────────────────────
const MRZ_WEIGHTS = [7, 3, 1];

export function mrzCharValue(c) {
  if (c === '<') return 0;
  if (c >= '0' && c <= '9') return c.charCodeAt(0) - 48;
  if (c >= 'A' && c <= 'Z') return c.charCodeAt(0) - 55; // A=10 … Z=35
  return -1;
}

export function mrzCheckDigit(str) {
  let sum = 0;
  for (let i = 0; i < str.length; i++) {
    const v = mrzCharValue(str[i]);
    if (v < 0) return null;
    sum += v * MRZ_WEIGHTS[i % 3];
  }
  return String(sum % 10);
}

// ── OCR confusion tables ──────────────────────────────────────────────────
// Ordered best-guess first. Used only to REPAIR a field whose check digit
// disagrees, so a wrong guess cannot survive undetected.
const TO_DIGIT = {
  '0': ['0', '8'], 'O': ['0'], 'D': ['0'], 'Q': ['0'], 'U': ['0'],
  '1': ['1', '7'], 'I': ['1'], 'L': ['1'], 'J': ['1'], '|': ['1'],
  '2': ['2', '7'], 'Z': ['2'],
  '3': ['3', '8', '9'], 'E': ['3'],
  '4': ['4', '1'], 'A': ['4'],
  '5': ['5', '6', '8'], 'S': ['5'],
  '6': ['6', '5', '8'], 'G': ['6'], 'C': ['6'],
  '7': ['7', '1', '2'], 'T': ['7'],
  '8': ['8', '3', '6', '0'], 'B': ['8'],
  '9': ['9', '8', '4'], 'P': ['9'],
  '<': ['0']
};

// For alphanumeric fields (passport number) — either direction.
const ALNUM_ALT = {
  '0': ['O', 'D', 'Q'], 'O': ['0', 'Q'], 'Q': ['0', 'O'], 'D': ['0'],
  '1': ['I', 'L'], 'I': ['1', 'L'], 'L': ['1', 'I'],
  '2': ['Z'], 'Z': ['2'],
  '5': ['S'], 'S': ['5'],
  '6': ['G', 'C'], 'G': ['6', 'C'], 'C': ['6', 'G'],
  '8': ['B', '3'], 'B': ['8'],
  '3': ['8'], '4': ['A'], 'A': ['4'],
  '7': ['T', '1'], 'T': ['7'],
  '9': ['P'], 'P': ['9'], 'G': ['6', '0'],
  'U': ['V'], 'V': ['U'], 'K': ['X'], 'X': ['K']
};

function digitCandidates(c) {
  return TO_DIGIT[c] || ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
}

// A check digit is only mod-10, so it cannot see an error of exactly ±10 —
// 'G'(16) vs '6'(6) is the classic case. Every solver therefore also takes a
// `plausible` predicate (calendar validity, passport-number shape) and prefers
// a candidate that satisfies BOTH it and the check digit.

export function isValidYYMMDD(s) {
  if (!/^\d{6}$/.test(s)) return false;
  const mm = +s.slice(2, 4), dd = +s.slice(4, 6);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return false;
  const long = [1, 3, 5, 7, 8, 10, 12].includes(mm) ? 31 : mm === 2 ? 29 : 30;
  return dd <= long;
}

// Try to make `raw` a numeric field whose check digit equals `check`.
function solveNumeric(raw, check, plausible) {
  const ok = (s) => mrzCheckDigit(s) === check;
  const good = (s) => ok(s) && (!plausible || plausible(s));

  const forced = raw.split('').map(c => digitCandidates(c)[0]).join('');
  if (good(forced)) return { value: forced, corrected: forced !== raw, valid: true };

  // Breadth-limited search; candidate lists are best-guess-first, so lower
  // enumeration indices correspond to fewer/likelier corrections.
  const cands = raw.split('').map(digitCandidates);
  const total = cands.reduce((a, l) => a * l.length, 1);
  let checkOnly = null;
  if (total <= 20000) {
    const idx = new Array(cands.length).fill(0);
    for (let n = 0; n < total; n++) {
      let rem = n;
      for (let i = cands.length - 1; i >= 0; i--) {
        idx[i] = rem % cands[i].length;
        rem = Math.floor(rem / cands[i].length);
      }
      const attempt = cands.map((l, i) => l[idx[i]]).join('');
      if (good(attempt)) return { value: attempt, corrected: true, valid: true };
      if (checkOnly === null && ok(attempt)) checkOnly = attempt;
    }
  }
  // Nothing satisfied both. If something matched the check digit but is not a
  // real date, it is not trustworthy — surface it as unverified.
  const value = checkOnly !== null ? checkOnly : forced;
  return { value, corrected: value !== raw, valid: false };
}

// Same idea for an alphanumeric field, using bounded edit distance.
function solveAlnum(raw, check, plausible) {
  const ok = (s) => mrzCheckDigit(s) === check;
  const good = (s) => ok(s) && (!plausible || plausible(s));

  const candidates = [raw];
  const chars = raw.split('');
  for (let i = 0; i < chars.length; i++) {
    for (const alt of (ALNUM_ALT[chars[i]] || [])) {
      const t = chars.slice(); t[i] = alt; candidates.push(t.join(''));
    }
  }
  for (let i = 0; i < chars.length; i++) {
    for (const ai of (ALNUM_ALT[chars[i]] || [])) {
      for (let j = i + 1; j < chars.length; j++) {
        for (const aj of (ALNUM_ALT[chars[j]] || [])) {
          const t = chars.slice(); t[i] = ai; t[j] = aj; candidates.push(t.join(''));
        }
      }
    }
  }
  // Prefer check-digit-valid AND well-formed; fall back to check-digit-valid.
  // Every passing candidate is also returned, in order of likelihood, so the
  // caller can pick the one that ALSO satisfies the composite check digit — a
  // single mod-10 digit lets one wrong substitution in ten slip through, and
  // with two substitutions in play a wrong "correction" is near-certain.
  const passing = candidates.filter(good).concat(candidates.filter(c => ok(c) && !good(c)));
  if (passing.length) return { value: passing[0], corrected: passing[0] !== raw, valid: true, options: passing };
  return { value: raw, corrected: false, valid: false, options: [] };
}

// Passport numbers are letters followed by digits (Bangladeshi: 2 letters + 7
// digits). Used to break check-digit ties like 'G' vs '6' in the last position.
function looksLikePassportNo(s) {
  const t = s.replace(/</g, '');
  return /^[A-Z]{0,3}[0-9]{5,9}$/.test(t);
}

// ── Normalisation ─────────────────────────────────────────────────────────
// OCR renders the '<' filler as all sorts of things; fold them back.
const FILLER_JUNK = /[«‹\\\/|{}\[\]()~^¬*+=_\-—–.,;:"'`’?!#$%&@]/g;

export function mrzNormalize(text) {
  return String(text || '')
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(FILLER_JUNK, '<')
    .replace(/[^A-Z0-9<]/g, '');
}

// Pull the two 44-char lines out of arbitrary OCR output.
// `l1raw` is the line exactly as OCR produced it (before padding to 44), which
// is what tells us whether the line really ended in filler or in letters.
export function mrzExtractLines(text) {
  const raw = String(text || '').toUpperCase();
  // Work line-by-line first — OCR usually preserves the line break.
  const lines = raw.split(/[\r\n]+/).map(mrzNormalize).filter(s => s.length >= 25);
  let l1 = '', l2 = '', l1raw = '';
  for (const s of lines) {
    if (!l1 && /^P[<A-Z]/.test(s) && s.includes('<<')) {
      l1raw = s.slice(0, 44);
      l1 = l1raw.padEnd(44, '<');
      continue;
    }
    if (!l2 && /^[A-Z0-9<]{9}[0-9<]/.test(s) && /[0-9]/.test(s)) {
      const cand = s.slice(0, 44).padEnd(44, '<');
      // line 2 must carry two 6-digit-ish date groups
      if (/[0-9]{5}/.test(cand)) { l2 = cand; continue; }
    }
  }
  if (l1 && l2) return { l1, l2, l1raw };

  // Fall back: one long run, split on the 'P<' anchor.
  const flat = mrzNormalize(raw);
  const at = flat.indexOf('P<');
  if (at >= 0 && flat.length >= at + 88) {
    return { l1: flat.substr(at, 44), l2: flat.substr(at + 44, 44), l1raw: flat.substr(at, 44) };
  }
  if (at >= 0 && flat.length >= at + 60) {
    // ragged tail — take what is there
    return { l1: flat.substr(at, 44), l2: flat.substr(at + 44).padEnd(44, '<').slice(0, 44),
             l1raw: flat.substr(at, 44) };
  }
  return { l1, l2, l1raw };
}

// ── Name field cleanup ────────────────────────────────────────────────────
// The '<' filler that pads line 1 out to 44 characters is a narrow angular
// glyph, and Tesseract frequently reads a long run of it as letters — which is
// how "SYED SHAHRIAR" becomes "SYED SHAHRIAR LKEKMERREEESKK". Those letters are
// always at the tail, so we drop trailing tokens that look like misread filler.
// The conditions are deliberately tight so a real trailing name survives.
const CHEVRON_CONFUSABLE = new Set(['K', 'X', 'C', 'E', 'L', 'R', 'M', 'W', 'V', 'S']);

export function isFillerLike(tok, touchesEnd, minLen = 4) {
  if (!tok || tok.length < minLen) return false;
  for (const ch of tok) if (!CHEVRON_CONFUSABLE.has(ch)) return false;
  // A token running to the very end of the line, with no filler after it, is
  // where the padding must have been — the strongest signal available.
  if (touchesEnd) return true;
  // Otherwise require a signature real names rarely have: a letter repeated
  // three or more times, or an implausibly long all-confusable run.
  const counts = Object.create(null);
  let max = 0;
  for (const ch of tok) { counts[ch] = (counts[ch] || 0) + 1; if (counts[ch] > max) max = counts[ch]; }
  return max >= 3 || tok.length >= 8;
}

// Split the line-1 name field into surname and given names, dropping filler
// that OCR turned into letters.
export function splitMRZNames(l1, l1raw) {
  const field = (l1 || '').slice(5);
  const raw = l1raw || l1 || '';
  // What OCR actually ended the line with, ignoring padding we added.
  const rawTail = (raw.slice(5)).replace(/<+$/, '');
  // Two conditions must hold before a trailing token counts as misread padding:
  //   - OCR read a full-width line (a truncated line just stops mid-name), and
  //   - that line ended in LETTERS, not in filler. If it ended in '<' then the
  //     padding was read correctly and the last token is a genuine name.
  const fullWidth = raw.length >= 40;
  const endedInLetters = /[A-Z0-9]$/.test(raw);
  const tailIsSuspect = fullWidth && endedInLetters;

  const parts = field.split('<<');
  const surnameTokens = (parts[0] || '').split('<').filter(Boolean);
  const givenTokens = parts.slice(1).join('<').split('<').filter(Boolean);

  // Trim misread filler that is glued onto the end of a real name token,
  // e.g. "SHAHRIYEOCECECCCCCECSCCCSS" -> "SHAHRI". Only applied when the line
  // ended in letters (so padding must have been misread) and only to a long
  // run, so ordinary endings like "-IAR" or "-ERS" are untouched.
  const trimFusedFiller = (tok) => {
    if (!tailIsSuspect || !tok || tok.length < 8) return tok;
    // The padding is one character repeated, so a misread of it appears as RUNS
    // of the SAME letter ("SHAHRIAR" + "SSSKKKKKKKKKK"). Peel off trailing runs
    // of >= 3 identical confusable letters; that stops exactly at the real name
    // instead of eating its final letter.
    let end = tok.length;
    for (;;) {
      let i = end;
      const ch = tok[end - 1];
      if (!ch || !CHEVRON_CONFUSABLE.has(ch)) break;
      while (i > 0 && tok[i - 1] === ch) i--;
      if (end - i < 3) break;          // not a run: this is real text
      end = i;
      if (end < 3) break;
    }
    if (end >= 3 && end < tok.length) return tok.slice(0, end);

    // Nothing repeated enough, but a long mixed run of confusable letters at
    // the tail is still filler that lost its structure.
    let j = tok.length;
    while (j > 0 && CHEVRON_CONFUSABLE.has(tok[j - 1])) j--;
    if (tok.length - j >= 5 && j >= 3) return tok.slice(0, j);
    return tok;
  };

  const dropTail = (tokens) => {
    // A run of two or more short all-confusable tokens at the end is filler
    // that lost its spacing. A single short token could be a real name ("LEE"),
    // so it is left alone.
    {
      const isShortConfusable = (t) => t.length <= 3 &&
        [...t].every(c => CHEVRON_CONFUSABLE.has(c));
      let run = 0;
      for (let i = tokens.length - 1; i >= 1 && isShortConfusable(tokens[i]); i--) run++;
      // Three or more such fragments is filler however the line ended, so this
      // is not gated on `tailIsSuspect`. Real trailing initials are safe: a
      // name like "JOHN A B C" uses letters outside the chevron-lookalike set,
      // so the run never reaches three.
      if (run >= 3 || (tailIsSuspect && run === 2)) {
        const tail = tokens.slice(tokens.length - run);
        const letters = new Set(tail.join('').split(''));
        // With exactly two fragments require the same letter — genuine trailing
        // initials come in pairs ("SYED M K") and must survive.
        if (run >= 3 || letters.size === 1) tokens.splice(tokens.length - run, run);
      }
    }
    let dropped = 0;
    while (tokens.length > 1) {
      const last = tokens[tokens.length - 1];
      const atEnd = tailIsSuspect && rawTail.endsWith(last);
      // Once a filler run has been removed we are demonstrably inside the
      // padding, so even single-character fragments there are filler. `atEnd`
      // still guards this: a real trailing initial is not what the OCR line
      // ends with, so it never satisfies the condition.
      const minLen = (atEnd && dropped > 0) ? 1 : 4;
      if (isFillerLike(last, atEnd, minLen)) { tokens.pop(); dropped++; }
      else break;
    }
    // A single remaining token that is clearly filler and sits at the line end
    // is filler too (a name field that OCR reduced to nothing but padding).
    if (tokens.length === 1 && tailIsSuspect && rawTail.endsWith(tokens[0])
        && isFillerLike(tokens[0], true) && tokens[0].length >= 6) {
      tokens.pop();
    }
    if (tokens.length) {
      const trimmed = trimFusedFiller(tokens[tokens.length - 1]);
      if (trimmed !== tokens[tokens.length - 1]) {
        if (trimmed.length >= 2) tokens[tokens.length - 1] = trimmed;
        else tokens.pop();
      }
    }
    return tokens;
  };

  // Names never contain digits. A given-name field made of digit-bearing
  // fragments ("K5 65KKEKKEK") is the filler run misread wholesale — typical
  // of a holder with NO given name, whose line is fillers from the surname to
  // the end. Report it empty rather than as garbage.
  let given = dropTail(givenTokens);
  if (given.some(t => /\d/.test(t))) {
    const clean = given.filter(t => !/\d/.test(t) && !(t.length >= 4 && [...t].every(c => CHEVRON_CONFUSABLE.has(c))));
    given = clean.length && clean.some(t => t.length >= 3) ? clean : [];
  }
  return {
    surname: dropTail(surnameTokens).join(' ').trim(),
    givenName: given.join(' ').trim()
  };
}

// ── Date helpers ──────────────────────────────────────────────────────────
function yymmddToDate(s, kind) {
  if (!/^\d{6}$/.test(s)) return '';
  const yy = parseInt(s.slice(0, 2), 10);
  const mm = s.slice(2, 4), dd = s.slice(4, 6);
  const mi = parseInt(mm, 10), di = parseInt(dd, 10);
  if (mi < 1 || mi > 12 || di < 1 || di > 31) return '';
  let year;
  if (kind === 'expiry') {
    year = yy < 70 ? 2000 + yy : 1900 + yy;      // expiries are in the future
  } else {
    const cutoff = new Date().getFullYear() % 100;
    year = yy <= cutoff ? 2000 + yy : 1900 + yy;  // births cannot be in the future
  }
  return `${dd}/${mm}/${year}`;
}

// ── Main parser ───────────────────────────────────────────────────────────
export function parseMRZ(text) {
  const { l1, l2, l1raw } = mrzExtractLines(text);
  const out = {
    ok: false, surname: '', givenName: '', passNo: '', nationality: '',
    dob: '', gender: '', passExpire: '',
    fields: {}, corrected: [], unverified: [], l1, l2, l1raw
  };
  if (!l2 || l2.length < 28) return out;

  // Names from line 1, with misread filler stripped from the tail.
  if (l1 && l1.length >= 30) {
    const names = splitMRZNames(l1, l1raw);
    out.surname = names.surname;
    out.givenName = names.givenName;
  }

  const mark = (name, r) => {
    out.fields[name] = r.valid;
    if (r.corrected) out.corrected.push(name);
    if (!r.valid) out.unverified.push(name);
    return r.value;
  };

  // Passport number (alphanumeric). Solved first, confirmed last: see below.
  const pnRaw = l2.slice(0, 9);
  const pnSolved = solveAlnum(pnRaw, l2[9], looksLikePassportNo);

  // Nationality — letters only
  out.nationality = l2.slice(10, 13).replace(/[^A-Z]/g, '');

  // Date of birth (numeric)
  const dobRaw = l2.slice(13, 19);
  const dob = mark('dob', solveNumeric(dobRaw, l2[19], isValidYYMMDD));
  out.dob = yymmddToDate(dob, 'dob');

  // Sex
  const sx = l2[20];
  out.gender = sx === 'M' ? 'Male' : sx === 'F' ? 'Female' : '';

  // Expiry (numeric)
  const expRaw = l2.slice(21, 27);
  const exp = mark('passExpire', solveNumeric(expRaw, l2[27], isValidYYMMDD));
  out.passExpire = yymmddToDate(exp, 'expiry');

  // Personal number field (28-41). Bangladeshi passports put the national ID
  // here, so it is a useful fallback when the printed value is unreadable.
  out.personalNo = l2.slice(28, 42).replace(/</g, '').trim();

  // Composite check over the whole record — the strongest signal we have.
  // It is evaluated with the CORRECTED dates in place; for the passport
  // number, each check-valid candidate is tried and the one the composite
  // agrees with wins. A corrected number that the composite rejects is not a
  // correction, it is a coincidence, and the field is reported unverified
  // with the raw reading instead.
  const compositeFor = (pnCand) =>
    mrzCheckDigit(pnCand + l2[9] + dob + l2[19] + exp + l2[27] + l2.slice(28, 43)) === l2[43];
  let pnResult = pnSolved;
  if (pnSolved.valid && pnSolved.corrected) {
    const agreed = (pnSolved.options || []).find(compositeFor);
    if (agreed) pnResult = { value: agreed, corrected: agreed !== pnRaw, valid: true };
    else if (compositeFor(pnRaw)) pnResult = { value: pnRaw, corrected: false, valid: true };
    else pnResult = { value: pnRaw, corrected: false, valid: false };
  }
  const pn = mark('passNo', pnResult);
  out.passNo = pn.replace(/</g, '').trim();
  out.compositeValid = compositeFor(pn);

  out.ok = !!(out.passNo && (out.dob || out.passExpire));
  // A read is "confident" when every field with a check digit agreed.
  out.confident = out.ok && out.unverified.length === 0 && out.corrected.length <= 1;
  return out;
}

// Score a candidate OCR result so callers can pick the best of several crops.
export function mrzScore(parsed) {
  if (!parsed || !parsed.ok) return 0;
  let s = 0;
  if (parsed.fields.passNo) s += 3;
  if (parsed.fields.dob) s += 3;
  if (parsed.fields.passExpire) s += 3;
  if (parsed.compositeValid) s += 4;
  // Weighted heavily: line 2 alone gives every checksummed field, so without
  // this an attempt that missed the name could still win.
  if (parsed.surname) s += 4;
  if (parsed.givenName) s += 3;
  if (parsed.nationality.length === 3) s += 1;
  if (parsed.gender) s += 1;
  // A read that needed repairs is worth less than one that did not: each
  // repair is a guess that merely satisfies a mod-10 digit. Two repairs in
  // one line is the signature of a garbage read that happens to add up.
  s -= 4 * (parsed.corrected || []).length;
  if (parsed.nationality && !/^[A-Z]{3}$/.test(parsed.nationality)) s -= 2;
  return s;
}
