import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

const publico = join(__dirname, '..', 'public');
const read = (file: string) => readFileSync(join(publico, file));

describe('portal compatível com CSP sem unsafe-inline (S-17)', () => {
  const html = read('index.html').toString('utf8');

  it('não tem script, estilo, manipulador inline nem recurso de CDN', () => {
    expect(html).not.toMatch(/<style|\sstyle=|\son\w+=|unpkg/i);
    for (const [, corpo] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) expect(corpo).toBe('');
  });

  // hashes oficiais (SRI) do Leaflet 1.9.4, os mesmos usados quando vinha do CDN
  it.each([
    ['vendor/leaflet/leaflet.js', '20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='],
    ['vendor/leaflet/leaflet.css', 'p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='],
  ])('%s é idêntico ao pacote oficial', (arquivo, sri) => {
    expect(createHash('sha256').update(read(arquivo)).digest('base64')).toBe(sri);
  });
});
