import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import { JSDOM, VirtualConsole } from 'jsdom';

/**
 * Accessibility guards for templates/settings-hub: every form control has a name,
 * icon-only buttons have an accessible name, status glyphs are announced, and the
 * shared stylesheet keeps a visible keyboard focus ring for the controls that had none.
 */
const root = path.resolve(__dirname, '../../../templates');
const html = fs.readFileSync(path.join(root, 'settings-hub/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'settings-hub/styles.css'), 'utf8');
// The template carries unresolved placeholders in its <style>, which jsdom reports as noise.
const doc = new JSDOM(html, { virtualConsole: new VirtualConsole() }).window.document;

function accessibleName(el: Element): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map(id => doc.getElementById(id)?.textContent?.trim() ?? '')
      .join(' ')
      .trim();
    if (text) {
      return text;
    }
  }
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) {
    return aria;
  }
  if (el.id) {
    const label = doc.querySelector(`label[for="${el.id}"]`);
    if (label?.textContent?.trim()) {
      return label.textContent.trim();
    }
  }
  const wrapping = el.closest('label');
  if (wrapping?.textContent?.trim()) {
    return wrapping.textContent.trim();
  }
  if (el.tagName === 'BUTTON' || el.tagName === 'A') {
    return el.textContent?.trim() ?? '';
  }
  return '';
}

describe('Settings Hub template accessibility', () => {
  it('names every select, text input, checkbox and textarea', () => {
    const unnamed = [...doc.querySelectorAll('select, textarea, input:not([type="hidden"])')]
      .filter(el => !accessibleName(el))
      .map(el => `<${el.tagName.toLowerCase()} id="${el.id}">`);
    expect(unnamed, unnamed.join(', ')).to.deep.equal([]);
  });

  it('gives every button and link a name, not just a title or an icon', () => {
    const unnamed = [...doc.querySelectorAll('button, a[href]')]
      .filter(el => !accessibleName(el))
      .map(el => `<${el.tagName.toLowerCase()} id="${el.id}" class="${el.className}">`);
    expect(unnamed, unnamed.join(', ')).to.deep.equal([]);
  });

  it('announces the API key status glyphs instead of leaving a bare symbol', () => {
    const dots = [...doc.querySelectorAll('.hub-card-status-dot')];
    expect(dots.length).to.be.greaterThan(0);
    for (const dot of dots) {
      expect(dot.getAttribute('role'), dot.id).to.equal('img');
      expect(dot.getAttribute('aria-label'), dot.id).to.match(/key|configured/i);
    }
  });

  it('hides the decorative MCP status dot, since the status text beside it says the same', () => {
    expect(doc.getElementById('mcpStatusDot')?.getAttribute('aria-hidden')).to.equal('true');
    expect(doc.getElementById('mcpStatusText')?.textContent?.trim()).to.not.equal('');
  });

  it('keeps a visible focus ring on tabs, select triggers, links and options', () => {
    for (const selector of ['.hub-tab-btn', '.pg-select-trigger', '.btn-link', '.hub-card-link', '.pg-select-option', '.nav-item']) {
      expect(css, selector).to.match(new RegExp(`${selector.replace('.', '\\.')}:focus-visible`));
    }
    // An option's focus style may not remove the outline without putting one back.
    const optionFocus = css.match(/\.pg-select-option:focus-visible\s*\{[^}]*\}/g) ?? [];
    expect(optionFocus.join('\n')).to.contain('outline: 1px solid');
    expect(optionFocus.join('\n')).to.not.match(/outline:\s*none/);
  });

  it('collapses the wrapper of a hidden select, so the model text box keeps its width', () => {
    expect(css).to.match(/\.pg-select:has\(> select\.pg-select-native\.hidden\)[^{}]*\{\s*display:\s*none;\s*\}/);
  });

  it('uses no positive tabindex', () => {
    expect(html).to.not.match(/tabindex="[1-9]/);
  });
});
