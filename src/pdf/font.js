import { readBundled } from '../files.js';

/**
 * The one font the PDF writer uses, and the Arabic shaping it needs.
 *
 * The server has no dependencies, so there is no shaping engine here. Instead
 * the font ships with a small table built offline by scripts/build-pdf-font.py:
 * the glyph id of every character we need, each letter's isolated, initial,
 * medial and final shape (taken from the font's own GSUB lookups), the lam-alef
 * ligatures, and every advance width. Shaping is then the joining rule itself:
 * a letter takes the shape its two neighbours allow.
 */

/** Joining classes: D joins both sides, R joins to the right only, T is a mark. */
const RIGHT_JOINING = new Set([
  0x0622, 0x0623, 0x0624, 0x0625, 0x0627, 0x0629, 0x062f, 0x0630, 0x0631, 0x0632,
  0x0648, 0x0649, 0x0671, 0x0672, 0x0673, 0x0675, 0x0676, 0x0677, 0x0688, 0x0689,
  0x068a, 0x068b, 0x068c, 0x068d, 0x068e, 0x068f, 0x0690, 0x0691, 0x0692, 0x0693,
  0x0694, 0x0695, 0x0696, 0x0697, 0x0698, 0x0699, 0x06c0, 0x06c3, 0x06c4, 0x06c5,
  0x06c6, 0x06c7, 0x06c8, 0x06c9, 0x06ca, 0x06cb, 0x06cd, 0x06cf, 0x06d2, 0x06d3,
  0x06d5, 0x06ee, 0x06ef, 0x06ba, 0x06bb, 0x06bc, 0x06be, 0x06c1,
]);

const NON_JOINING = new Set([0x0621, 0x0674, 0x06dd]);

const DUAL_JOINING = new Set([
  0x0626, 0x0628, 0x062a, 0x062b, 0x062c, 0x062d, 0x062e, 0x0633, 0x0634, 0x0635,
  0x0636, 0x0637, 0x0638, 0x0639, 0x063a, 0x0640, 0x0641, 0x0642, 0x0643, 0x0644,
  0x0645, 0x0646, 0x0647, 0x064a, 0x066e, 0x066f, 0x0678, 0x0679, 0x067a, 0x067b,
  0x067c, 0x067d, 0x067e, 0x067f, 0x0680, 0x0681, 0x0682, 0x0683, 0x0684, 0x0685,
  0x0687, 0x069a, 0x069b, 0x069c, 0x069d, 0x069e, 0x069f, 0x06a0, 0x06a1, 0x06a2,
  0x06a3, 0x06a4, 0x06a5, 0x06a6, 0x06a7, 0x06a8, 0x06a9, 0x06aa, 0x06ab, 0x06ac,
  0x06ad, 0x06ae, 0x06af, 0x06b0, 0x06b1, 0x06b2, 0x06b3, 0x06b4, 0x06b5, 0x06b6,
  0x06b7, 0x06b8, 0x06b9, 0x06bf, 0x06c1, 0x06c2, 0x06cc, 0x06ce, 0x06d0, 0x06d1,
  0x06fa, 0x06fb, 0x06fc, 0x06ff,
]);

/** Marks ride on the letter before them and do not break a join. */
function isMark(cp) {
  return (
    (cp >= 0x064b && cp <= 0x065f) ||
    cp === 0x0670 ||
    (cp >= 0x06d6 && cp <= 0x06dc) ||
    (cp >= 0x06df && cp <= 0x06e4) ||
    (cp >= 0x06e7 && cp <= 0x06e8) ||
    (cp >= 0x06ea && cp <= 0x06ed)
  );
}

/** Signs that open or close: in a line read from the right each is drawn as its mirror. */
const MIRROR = new Map(['()', '[]', '«»'].flatMap(([open, close]) => [[open, close], [close, open]]));

const ALEF_FAMILY = new Set([0x0622, 0x0623, 0x0625, 0x0627, 0x0671]);
const LAM = 0x0644;

/** Arabic letters and Arabic punctuation read right to left; the rest does not. */
export function isRtlCode(cp) {
  if (cp >= 0x0600 && cp <= 0x06ff) return true;
  if (cp >= 0x0750 && cp <= 0x077f) return true;
  if (cp >= 0xfb50 && cp <= 0xfdff) return true;
  if (cp >= 0xfe70 && cp <= 0xfeff) return true;
  return false;
}

function joiningClass(cp) {
  if (isMark(cp)) return 'T';
  if (NON_JOINING.has(cp)) return 'N';
  if (RIGHT_JOINING.has(cp)) return 'R';
  if (DUAL_JOINING.has(cp)) return 'D';
  return null; // not a letter: punctuation, a space, a digit
}

export class PdfFont {
  constructor() {
    this.map = JSON.parse(readBundled('assets/pdf/IBMPlexSansArabic-Regular.map.json').toString('utf8'));
    this.bytes = readBundled(`assets/pdf/${this.map.file}`);
    this.unitsPerEm = this.map.unitsPerEm;
    this.spaceWidth = this.widthOf(this.glyphOf(0x20));
    this.cache = new Map();
  }

  glyphOf(code) {
    const gid = this.map.cmap[String(code)];
    return gid === undefined ? null : gid;
  }

  widthOf(gid) {
    if (gid == null) return 0;
    const width = this.map.widths[gid];
    return Number.isFinite(width) ? width : 0;
  }

  /** The glyph for one of the four shapes: 0 isolated, 1 initial, 2 medial, 3 final. */
  shape(gid, form) {
    const forms = this.map.forms[String(gid)];
    if (!forms) return gid;
    return forms[form] ?? gid;
  }

  ligature(lamGid, alefGid) {
    const lig = this.map.ligs[`${lamGid},${alefGid}`];
    return lig === undefined ? null : lig;
  }

  /**
   * A run of right-to-left text as glyph ids, already in the order they are
   * drawn (left to right on the page) with their advance widths in font units.
   */
  shapeRtl(text) {
    const chars = [...text].map((character) => {
      const code = character.codePointAt(0);
      return { code, gid: this.glyphOf(code), cls: joiningClass(code) };
    });

    const letters = [];
    chars.forEach((char, index) => {
      if (char.cls === 'D' || char.cls === 'R' || char.cls === 'N') letters.push(index);
    });

    const forms = chars.map(() => 0);
    letters.forEach((index, position) => {
      const current = chars[index];
      const previous = position > 0 ? chars[letters[position - 1]] : null;
      const next = position < letters.length - 1 ? chars[letters[position + 1]] : null;
      const currentJoinsBack = current.cls === 'D' || current.cls === 'R';
      const currentJoinsForward = current.cls === 'D';
      const previousJoinsForward = previous ? previous.cls === 'D' : false;
      const nextJoinsBack = next ? next.cls === 'D' || next.cls === 'R' : false;
      const joinPrevious = previousJoinsForward && currentJoinsBack;
      const joinNext = currentJoinsForward && nextJoinsBack;
      forms[index] = joinPrevious ? (joinNext ? 2 : 3) : joinNext ? 1 : 0;
    });

    // Lam followed by an alef is one glyph, not two: the ligature the font
    // itself defines for that pair.
    const glyphs = [];
    for (let index = 0; index < chars.length; index += 1) {
      const char = chars[index];
      if (char.gid == null) continue;
      const gid = this.shape(char.gid, forms[index]);
      const nextIndex = letters[letters.indexOf(index) + 1];
      if (char.code === LAM && nextIndex !== undefined && ALEF_FAMILY.has(chars[nextIndex].code)) {
        const lamForm = forms[index];
        const alefForm = forms[nextIndex];
        if ((lamForm === 1 || lamForm === 2) && (alefForm === 0 || alefForm === 3)) {
          const alefGid = this.shape(chars[nextIndex].gid, alefForm);
          const ligature = this.ligature(gid, alefGid);
          if (ligature != null) {
            glyphs.push(ligature);
            index = nextIndex;
            continue;
          }
        }
      }
      glyphs.push(gid);
    }

    glyphs.reverse();
    return {
      glyphs,
      width: glyphs.reduce((total, gid) => total + this.widthOf(gid), 0),
    };
  }

  /** A run of left-to-right text: one glyph per character, no shaping. */
  shapeLtr(text) {
    const glyphs = [];
    for (const character of text) {
      const gid = this.glyphOf(character.codePointAt(0));
      if (gid != null) glyphs.push(gid);
    }
    return {
      glyphs,
      width: glyphs.reduce((total, gid) => total + this.widthOf(gid), 0),
    };
  }

  /**
   * A line split into runs, laid out from the right edge leftwards.
   *
   * A space is a separator between words, not a run of its own: `space` marks
   * the runs that follow one, so a word never picks up a double gap.
   */
  runs(text) {
    const key = String(text ?? '');
    const cached = this.cache.get(key);
    if (cached) return cached;
    const tokens = [];
    const words = key.split(/[ \t\u00a0]+/).filter((word) => word.length);
    words.forEach((word, wordIndex) => {
      let buffer = '';
      let bufferRtl = null;
      let first = true;
      const flush = () => {
        if (!buffer) return;
        const shaped = bufferRtl ? this.shapeRtl(buffer) : this.shapeLtr(buffer);
        tokens.push({ text: buffer, rtl: bufferRtl, space: wordIndex > 0 && first, ...shaped });
        first = false;
        buffer = '';
        bufferRtl = null;
      };
      for (const character of word) {
        // A bracket belongs to the line and not to the word it touches, so it stands on
        // its own and the line decides which way it faces.
        if (MIRROR.has(character)) {
          flush();
          tokens.push({
            text: character, rtl: false, space: wordIndex > 0 && first, ...this.shapeLtr(character), mirrored: this.shapeLtr(MIRROR.get(character)).glyphs,
          });
          first = false;
          continue;
        }
        const code = character.codePointAt(0);
        const rtl = isRtlCode(code);
        if (bufferRtl !== null && rtl !== bufferRtl) flush();
        bufferRtl = rtl;
        buffer += character;
      }
      flush();
    });
    this.cache.set(key, tokens);
    return tokens;
  }

  /** The base direction of a line: its first letter decides. A number has none, so it only counts where there are no letters. */
  direction(text) {
    for (const character of String(text ?? '')) {
      const code = character.codePointAt(0);
      if (isRtlCode(code)) return 'rtl';
      if (/[A-Za-z]/.test(character)) return 'ltr';
    }
    return /[0-9]/.test(String(text ?? '')) ? 'ltr' : 'rtl';
  }

  /** Width of a whole line, in points. */
  measure(text, size) {
    let units = 0;
    for (const token of this.runs(text)) {
      units += token.width;
      if (token.space) units += this.spaceWidth;
    }
    return (units / this.unitsPerEm) * size;
  }

  /** Greedy wrapping on spaces, so a long reason does not run off the sheet. */
  wrap(text, size, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && this.measure(candidate, size) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    return lines;
  }
}

let cachedFont = null;

/** The shipped font, loaded once per process. */
export function payslipFont() {
  if (cachedFont) return cachedFont;
  cachedFont = new PdfFont();
  return cachedFont;
}
