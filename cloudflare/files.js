import { provideFiles } from '../src/files.js';
import schema from './schema.sql';
import fontMap from '../assets/pdf/IBMPlexSansArabic-Regular.map.json';
import fontTtf from '../assets/pdf/IBMPlexSansArabic-Regular.ttf';
import logo from '../public/assets/logo-print.png';
import medixMark from '../public/assets/medix-mark-clean.png';
import template from '../public/templates/employee-import.xlsx';

export { schema as CLOUD_SCHEMA };

export function provideBundledFiles() {
  provideFiles({
    'assets/pdf/IBMPlexSansArabic-Regular.map.json': new TextEncoder().encode(JSON.stringify(fontMap)),
    'assets/pdf/IBMPlexSansArabic-Regular.ttf': new Uint8Array(fontTtf),
    'public/assets/logo-print.png': new Uint8Array(logo),
    'public/assets/medix-mark-clean.png': new Uint8Array(medixMark),
    'public/templates/employee-import.xlsx': new Uint8Array(template),
  });
}
