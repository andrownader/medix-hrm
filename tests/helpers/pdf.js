/**
 * Reads back a PDF this app wrote: its pages, and every run of text with the place it
 * stands in. A paper is then checked as a reader sees it: what is on it, and that no
 * text runs off the page or over its neighbour.
 */
import zlib from 'node:zlib';
import { payslipFont } from '../../src/pdf/font.js';

const font = payslipFont();
const hexOf = (glyphs) => glyphs.map((gid) => gid.toString(16).padStart(4, '0')).join('');

export function readPdf(buffer) {
  const text = buffer.toString('latin1');
  const streams = new Map();
  for (const match of text.matchAll(/(\d+) 0 obj\n<<[^\n]*\/Length (\d+) >>\nstream\n/g)) {
    const start = match.index + match[0].length;
    streams.set(Number(match[1]), buffer.subarray(start, start + Number(match[2])));
  }
  return [...text.matchAll(/\/Type \/Page \/Parent[^\n]*?\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\][^\n]*\/Contents (\d+) 0 R/g)].map(([, width, height, contents]) => {
    const ops = zlib.inflateSync(streams.get(Number(contents))).toString('latin1');
    const runs = [...ops.matchAll(/BT \/F1 ([\d.]+) Tf [\d. ]+ rg ([-\d.]+) ([-\d.]+) Td <([0-9a-f]+)> Tj ET/g)].map(([, size, x, y, hex]) => {
      const glyphs = hex.match(/.{4}/g).map((each) => parseInt(each, 16));
      const long = glyphs.reduce((sum, gid) => sum + font.widthOf(gid), 0) / font.unitsPerEm;
      return { hex, size: Number(size), x: Number(x), y: Number(y), right: Number(x) + long * Number(size) };
    });
    return new PaperPage(Number(width), Number(height), runs);
  });
}

class PaperPage {
  constructor(width, height, runs) {
    Object.assign(this, { width, height, runs });
  }

  /** Every place a word or a number is written on the page. */
  find(word) {
    return this.runs.filter((run) => run.hex === hexOf(font.runs(word)[0].glyphs));
  }

  /** True when every word of a text is on the page. */
  has(text) {
    return font.runs(text).every((token) => this.runs.some((run) => run.hex === hexOf(token.glyphs) || (token.mirrored && run.hex === hexOf(token.mirrored))));
  }

  /** Text past the edge of the paper, or over the text beside it. */
  get faults() {
    const margin = 20;
    const off = this.runs.filter((run) => run.x < margin || run.right > this.width - margin || run.y < margin || run.y > this.height - 8).length;
    let over = 0;
    const lines = new Map();
    for (const run of this.runs) lines.set(run.y, [...(lines.get(run.y) || []), run]);
    for (const line of lines.values()) {
      line.sort((a, b) => a.x - b.x);
      for (let i = 1; i < line.length; i += 1) if (line[i].x < line[i - 1].right - 0.3) over += 1;
    }
    return { off, over };
  }

  get clean() {
    const { off, over } = this.faults;
    return off === 0 && over === 0;
  }
}
