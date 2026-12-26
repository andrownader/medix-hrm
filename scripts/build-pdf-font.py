#!/usr/bin/env python3
"""Build the glyph table the PDF writer needs from the shipped font.

The server runs with no dependencies, so it cannot shape Arabic with a real
shaping engine. It does not have to: this script reads the font once, offline,
and writes a JSON table next to it:

  * cmap     — code point -> glyph id
  * widths   — advance width of every glyph, in font units
  * forms    — for each letter: its isolated, initial, medial and final glyph
  * ligs     — lam + alef ligatures, keyed by the two component glyph ids

The forms come from the font's own GSUB `init`/`medi`/`fina` lookups, which are
single substitutions, so the mapping is exact rather than guessed.

Run: python3 scripts/build-pdf-font.py
"""
import json
import os
import sys

from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, 'assets', 'pdf')
FONT_FILE = 'IBMPlexSansArabic-Regular.ttf'
OUT_FILE = 'IBMPlexSansArabic-Regular.map.json'

RANGES = [
    (0x20, 0x7E),    # latin, digits, punctuation
    (0xA0, 0xFF),    # latin-1 supplement
    (0x600, 0x6FF),  # arabic
    (0x200C, 0x200F),
    (0x2010, 0x203A),
    (0x2044, 0x2044),
    (0x20AC, 0x20AC),
    (0xFB50, 0xFDFF),  # arabic presentation forms A
    (0xFE70, 0xFEFF),  # arabic presentation forms B
]


def feature_lookups(table, tag):
    out = []
    for record in table.FeatureList.FeatureRecord:
        if record.FeatureTag == tag:
            out.extend(record.Feature.LookupListIndex)
    return out


def single_map(font, tag):
    """glyph name -> substitute glyph name for a single-substitution feature."""
    gsub = font['GSUB'].table
    mapping = {}
    for index in feature_lookups(gsub, tag):
        lookup = gsub.LookupList.Lookup[index]
        subtables = lookup.SubTable
        if not isinstance(subtables, list):
            subtables = [subtables]
        for sub in subtables:
            if getattr(sub, 'LookupType', lookup.LookupType) not in (1, None):
                if lookup.LookupType != 1:
                    continue
            if getattr(sub, 'Format', None) == 2:
                for name, sub_name in zip(sub.mapping, sub.substitute):
                    mapping[name] = sub_name
            elif hasattr(sub, 'mapping'):
                mapping.update(sub.mapping)
    return mapping


def ligature_map(font, tag):
    """(component glyph names) -> ligature glyph name."""
    gsub = font['GSUB'].table
    out = {}
    for index in feature_lookups(gsub, tag):
        lookup = gsub.LookupList.Lookup[index]
        if lookup.LookupType != 4:
            continue
        subtables = lookup.SubTable
        if not isinstance(subtables, list):
            subtables = [subtables]
        for sub in subtables:
            for first, ligatures in sub.ligatures.items():
                for lig in ligatures:
                    out[(first, *lig.Component)] = lig.LigGlyph
    return out


def main():
    path = os.path.join(ASSETS, FONT_FILE)
    font = TTFont(path)
    order = font.getGlyphOrder()
    gid = {name: index for index, name in enumerate(order)}
    cmap = font.getBestCmap()

    init = single_map(font, 'init')
    medi = single_map(font, 'medi')
    fina = single_map(font, 'fina')

    forms = {}
    for name in order:
        if name in init or name in medi or name in fina:
            forms[gid[name]] = [
                gid[name],
                gid.get(init.get(name), gid[name]),
                gid.get(medi.get(name), gid[name]),
                gid.get(fina.get(name), gid[name]),
            ]

    ligs = {}
    for components, lig in ligature_map(font, 'rlig').items():
        if len(components) != 2:
            continue
        a, b = components
        if a in gid and b in gid and lig in gid:
            ligs[f'{gid[a]},{gid[b]}'] = gid[lig]

    widths = []
    hmtx = font['hmtx']
    for name in order:
        widths.append(int(round(hmtx[name][0])))

    cmap_out = {}
    for low, high in RANGES:
        for code in range(low, high + 1):
            name = cmap.get(code)
            if name is not None and name in gid:
                cmap_out[str(code)] = gid[name]

    head = font['head']
    hhea = font['hhea']
    os2 = font['OS/2'] if 'OS/2' in font else None
    post = font['post']

    data = {
        'file': FONT_FILE,
        'postscriptName': 'IBMPlexSansArabic-Regular',
        'family': 'IBM Plex Sans Arabic',
        'unitsPerEm': head.unitsPerEm,
        'ascent': int(hhea.ascent),
        'descent': int(hhea.descent),
        'lineGap': int(hhea.lineGap),
        'capHeight': int(getattr(os2, 'sCapHeight', 700) or 700),
        'xHeight': int(getattr(os2, 'sxHeight', 520) or 520),
        'bbox': [int(head.xMin), int(head.yMin), int(head.xMax), int(head.yMax)],
        'italicAngle': float(post.italicAngle or 0),
        'glyphCount': len(order),
        'widths': widths,
        'cmap': cmap_out,
        'forms': {str(key): value for key, value in forms.items()},
        'ligs': ligs,
    }

    out_path = os.path.join(ASSETS, OUT_FILE)
    with open(out_path, 'w', encoding='utf-8') as handle:
        json.dump(data, handle, ensure_ascii=False, separators=(',', ':'))
        handle.write('\n')

    print(f'font: {FONT_FILE} ({os.path.getsize(path)} bytes)')
    print(f'glyphs: {len(order)}  cmap entries: {len(cmap_out)}  forms: {len(forms)}  ligatures: {len(ligs)}')
    print(f'wrote {out_path} ({os.path.getsize(out_path)} bytes)')


if __name__ == '__main__':
    sys.exit(main())
