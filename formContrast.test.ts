import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Form entry contrast rule (Matthew, Dec 5 2026): every form entry is
 * black text on a white background. The app shell is dark with white
 * inherited text, so index.css carries unlayered global rules that win
 * over Tailwind's layered background/text utilities on fields. Pin them so
 * a refactor cannot silently bring back white-on-white typed text.
 */
const css = readFileSync(join(process.cwd(), 'index.css'), 'utf8').replace(/\s+/g, ' ');

describe('form entry contrast (index.css)', () => {
  it('forces black text on white for text inputs, textarea, and select', () => {
    expect(css).toMatch(/textarea:not\(\[hidden\]\), select:not\(\[hidden\]\)\s*\{[^}]*background-color:\s*#ffffff;/);
    expect(css).toMatch(/textarea:not\(\[hidden\]\), select:not\(\[hidden\]\)\s*\{[^}]*color:\s*#000000;/);
    expect(css).toMatch(/caret-color:\s*#000000;/);
    expect(css).toMatch(/color-scheme:\s*light;/);
  });

  it('excludes non-text controls from the white-field rule', () => {
    for (const type of ['checkbox', 'radio', 'range', 'color', 'file', 'hidden']) {
      expect(css).toContain(`:not([type='${type}'])`);
    }
  });

  it('keeps placeholder, disabled, read-only, and option text readable', () => {
    expect(css).toMatch(/::placeholder\s*\{[^}]*color:\s*#595959;/);
    expect(css).toMatch(/select:not\(\[hidden\]\):disabled\s*\{[^}]*color:\s*#374151;/);
    expect(css).toMatch(/textarea:not\(\[hidden\]\)\[readonly\]\s*\{[^}]*color:\s*#000000;/);
    expect(css).toMatch(/select:not\(\[hidden\]\) option,[\s\S]*?\{[^}]*background-color:\s*#ffffff;[^}]*color:\s*#000000;/);
  });

  it('forces autofill text black on white', () => {
    expect(css).toMatch(/input:-webkit-autofill,[\s\S]*?-webkit-text-fill-color:\s*#000000;/);
    expect(css).toMatch(/box-shadow:\s*inset 0 0 0 1000px #ffffff;/);
  });

  it('keeps a visible focus outline on form entries', () => {
    expect(css).toMatch(/select:not\(\[hidden\]\):focus\s*\{[^}]*outline:\s*2px solid #f97316;/);
  });
});
