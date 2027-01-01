import fs from 'node:fs';
import zlib from 'node:zlib';
import { payslipFont } from './font.js';

/**
 * A very small PDF writer: pages, text, rules, boxes and one image.
 *
 * It exists because the server has no dependencies and a payslip has to leave
 * the app as a real file, not as a print dialog. Everything here is the PDF
 * format itself: objects, a page tree, one embedded TrueType font used as a
 * CID font (so Arabic glyph ids are what we draw), and Flate-compressed
 * streams.
 *
 * Coordinates are given from the top-left corner, the way a page reads, and
 * converted once when they are written out.
 */

const A4 = { width: 595.28, height: 841.89 };

function escapeName(value) {
  return String(value).replace(/[^\x20-\x7e]/g, '');
}

function hex(hexColor) {
  const value = String(hexColor || '#000000').replace('#', '');
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

/* ------------------------------- images -------------------------------- */

/** Decodes an 8-bit PNG into raw RGB pixels, composited on white. */
export function readPng(file) {
  const data = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  if (data.subarray(0, 8).toString('binary') !== '\x89PNG\r\n\x1a\n') throw new Error('not a png');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.subarray(offset + 4, offset + 8).toString('ascii');
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      if (body[12] !== 0) throw new Error('interlaced png');
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    offset += length + 12;
  }
  if (bitDepth !== 8) throw new Error(`png bit depth ${bitDepth}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`png color type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 3);
  const previous = Buffer.alloc(stride);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)];
    const line = raw.subarray(row * (stride + 1) + 1, row * (stride + 1) + 1 + stride);
    const out = Buffer.alloc(stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= channels ? out[index - channels] : 0;
      const up = previous[index];
      const upLeft = index >= channels ? previous[index - channels] : 0;
      let value = line[index];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[index] = value & 0xff;
    }
    for (let column = 0; column < width; column += 1) {
      const source = column * channels;
      const target = (row * width + column) * 3;
      const alpha = channels === 4 ? out[source + 3] / 255 : 1;
      for (let channel = 0; channel < 3; channel += 1) {
        const base = channels === 1 ? out[source] : out[source + channel];
        pixels[target + channel] = Math.round(base * alpha + 255 * (1 - alpha));
      }
    }
    out.copy(previous);
  }
  return { width, height, pixels };
}

/* ------------------------------- document ------------------------------- */

class Page {
  constructor(document) {
    this.document = document;
    this.ops = [];
  }

  /** Vertical position helper: the document counts from the top of the page. */
  y(top) {
    return this.document.height - top;
  }

  rect(x, top, width, height, color) {
    this.ops.push(`${hex(color)} rg ${x.toFixed(2)} ${(this.y(top + height)).toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f`);
    return this;
  }

  rule(x1, top, x2, { width = 0.6, color = '#d6dbe3' } = {}) {
    this.ops.push(
      `${hex(color)} RG ${width.toFixed(2)} w ${x1.toFixed(2)} ${this.y(top).toFixed(2)} m ${x2.toFixed(2)} ${this.y(top).toFixed(2)} l S`,
    );
    return this;
  }

  image(name, x, top, width, height) {
    const asset = this.document.images.get(name);
    if (!asset) throw new Error(`no image ${name}`);
    this.ops.push(
      `q ${width.toFixed(2)} 0 0 ${height.toFixed(2)} ${x.toFixed(2)} ${(this.y(top + height)).toFixed(2)} cm /${asset.name} Do Q`,
    );
    return this;
  }

  /**
   * Draws one line of text. Right-to-left text is placed run by run from the
   * right edge, so the first word of the line is the rightmost one.
   */
  text(text, x, top, { size = 10, color = '#111827', align = 'right', width = 0, maxWidth = 0 } = {}) {
    const font = this.document.font;
    const value = String(text ?? '');
    const tokens = font.runs(value);
    const space = (font.spaceWidth / font.unitsPerEm) * size;
    let total = 0;
    tokens.forEach((token) => {
      total += (token.width / font.unitsPerEm) * size;
      if (token.space) total += space;
    });

    // Which way the line runs: the first letter with a direction decides it, so
    // an Arabic line starts at the right and a Latin one at the left.
    const rtl = font.direction(value) === 'rtl';
    let start = x;
    if (align === 'right') start = x + width - total;
    else if (align === 'center') start = x + (width - total) / 2;
    if (maxWidth && total > maxWidth) start = x;

    const baseline = this.y(top) - size * 0.82;
    let cursor = rtl ? start + total : start;
    for (const token of tokens) {
      const advance = (token.width / font.unitsPerEm) * size;
      if (rtl) {
        if (token.space) cursor -= space;
        cursor -= advance;
      } else if (token.space) {
        cursor += space;
      }
      const glyphs = (rtl && token.mirrored) || token.glyphs;
      const glyphHex = glyphs.map((gid) => gid.toString(16).padStart(4, '0')).join('');
      if (glyphHex) {
        this.ops.push(
          `BT /F1 ${size.toFixed(2)} Tf ${hex(color)} rg ${cursor.toFixed(2)} ${baseline.toFixed(2)} Td <${glyphHex}> Tj ET`,
        );
        this.document.useGlyphs(glyphs);
      }
      if (!rtl) cursor += advance;
    }
    return total;
  }

  /** Draws text wrapped to `maxWidth`; returns the height it used. */
  paragraph(text, x, top, { size = 9, color = '#4b5563', align = 'right', width, lineHeight = 1.5 } = {}) {
    const font = this.document.font;
    const lines = font.wrap(String(text ?? ''), size, width);
    lines.forEach((line, index) => {
      this.text(line, x, top + index * size * lineHeight, { size, color, align, width });
    });
    return lines.length * size * lineHeight;
  }
}

export class PdfDocument {
  constructor({ width = A4.width, height = A4.height, font = null } = {}) {
    this.width = width;
    this.height = height;
    this.font = font || payslipFont();
    this.pages = [];
    this.images = new Map();
    this.used = new Set();
  }

  useGlyphs(glyphs) {
    for (const gid of glyphs) this.used.add(gid);
  }

  addImage(name, file) {
    const png = readPng(file);
    this.images.set(name, { name, width: png.width, height: png.height, data: png.pixels });
  }

  addPage() {
    const page = new Page(this);
    this.pages.push(page);
    return page;
  }

  get pageCount() {
    return this.pages.length;
  }

  build() {
    const objects = [];
    const push = (body) => {
      objects.push(body);
      return objects.length; // 1-based object number
    };

    // 1 catalog, 2 page tree (filled in later), 3 font, then the font's parts.
    const catalogId = push(null);
    const pagesId = push(null);

    const font = this.font;
    const descriptorId = push(null);
    const fontFileId = push({
      stream: font.bytes,
      dictionary: `/Length1 ${font.bytes.length} /Filter /FlateDecode`,
      compressed: true,
    });
    objects[descriptorId - 1] =
      `<< /Type /FontDescriptor /FontName /${escapeName(font.map.postscriptName)} ` +
      `/Flags 4 /FontBBox [${font.map.bbox.join(' ')}] /ItalicAngle ${font.map.italicAngle} ` +
      `/Ascent ${font.map.ascent} /Descent ${font.map.descent} /CapHeight ${font.map.capHeight} ` +
      `/StemV 80 /FontFile2 ${fontFileId} 0 R >>`;

    const widths = [...this.used]
      .sort((a, b) => a - b)
      .map((gid) => `${gid} [${Math.round((font.widthOf(gid) * 1000) / font.unitsPerEm)}]`)
      .join(' ');

    const cidFontId = push(
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${escapeName(font.map.postscriptName)} ` +
        `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
        `/FontDescriptor ${descriptorId} 0 R /DW 600 /W [${widths}] /CIDToGIDMap /Identity >>`,
    );
    const type0Id = push(
      `<< /Type /Font /Subtype /Type0 /BaseFont /${escapeName(font.map.postscriptName)} ` +
        `/Encoding /Identity-H /DescendantFonts [${cidFontId} 0 R] >>`,
    );

    const imageIds = new Map();
    for (const asset of this.images.values()) {
      const id = push({
        stream: asset.data,
        dictionary:
          `/Type /XObject /Subtype /Image /Width ${asset.width} /Height ${asset.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
        compressed: true,
      });
      imageIds.set(asset.name, id);
    }

    const resources =
      `<< /Font << /F1 ${type0Id} 0 R >>` +
      (imageIds.size
        ? ` /XObject << ${[...imageIds].map(([name, id]) => `/${name} ${id} 0 R`).join(' ')} >>`
        : '') +
      ' >>';

    const pageIds = [];
    for (const page of this.pages) {
      const content = Buffer.from(page.ops.join('\n'), 'latin1');
      const contentId = push({
        stream: content,
        dictionary: `/Filter /FlateDecode`,
        compressed: true,
      });
      const pageId = push(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.width.toFixed(2)} ${this.height.toFixed(2)}] ` +
          `/Resources ${resources} /Contents ${contentId} 0 R >>`,
      );
      pageIds.push(pageId);
    }

    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] =
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    // Serialize.
    const chunks = [];
    const offsets = [];
    let position = 0;
    const write = (value) => {
      const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value, 'latin1');
      chunks.push(buffer);
      position += buffer.length;
    };
    write('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
    objects.forEach((object, index) => {
      offsets.push(position);
      write(`${index + 1} 0 obj\n`);
      if (object && typeof object === 'object') {
        const data = object.compressed ? zlib.deflateSync(object.stream) : object.stream;
        write(`<< ${object.dictionary} /Length ${data.length} >>\nstream\n`);
        write(data);
        write('\nendstream\n');
      } else {
        write(`${object}\n`);
      }
      write('endobj\n');
    });
    const xref = position;
    write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    for (const offset of offsets) write(`${String(offset).padStart(10, '0')} 00000 n \n`);
    write(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return Buffer.concat(chunks);
  }
}

export { A4 };
