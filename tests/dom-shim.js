'use strict';

class Node {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
}

class TextNode extends Node {
  constructor(text) {
    super(3);
    this.nodeValue = String(text || '');
  }

  get textContent() {
    return this.nodeValue;
  }
}

class Element extends Node {
  constructor(tagName) {
    super(1);
    this.tagName = String(tagName || '').toUpperCase();
    this._attrs = Object.create(null);
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get className() {
    return this._attrs.class || '';
  }

  set className(val) {
    this._attrs.class = String(val || '');
  }

  get id() {
    return this._attrs.id || '';
  }

  set id(val) {
    this._attrs.id = String(val || '');
  }

  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }

  setAttribute(name, value) {
    this._attrs[String(name).toLowerCase()] = String(value);
  }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return Object.prototype.hasOwnProperty.call(this._attrs, key) ? this._attrs[key] : null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, String(name).toLowerCase());
  }

  matchesSelectorPart(part) {
    const p = part.trim();
    if (!p) return false;
    if (p.startsWith('[')) {
      const m = p.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
      if (!m) return false;
      if (m[2] !== undefined) return this.getAttribute(m[1]) === m[2];
      return this.hasAttribute(m[1]);
    }
    const colonIdx = p.indexOf(':');
    const base = colonIdx >= 0 ? p.slice(0, colonIdx) : p;
    const pseudo = colonIdx >= 0 ? p.slice(colonIdx) : '';
    if (this.tagName.toLowerCase() !== base.toLowerCase()) return false;
    if (pseudo === ':first-child') {
      const parent = this.parentElement;
      return parent ? parent.children[0] === this : false;
    }
    return true;
  }

  matchesSingleSelector(selector) {
    const parts = selector.trim().split(/\s+/);
    let curr = this;
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      if (!curr || !curr.matchesSelectorPart(parts[i])) {
        if (i === parts.length - 1) return false;
        let ancestor = curr ? curr.parentElement : null;
        while (ancestor && !ancestor.matchesSelectorPart(parts[i])) {
          ancestor = ancestor.parentElement;
        }
        if (!ancestor) return false;
        curr = ancestor.parentElement;
      } else {
        curr = curr.parentElement;
      }
    }
    return true;
  }

  querySelectorAll(selectorString) {
    const selectors = selectorString.split(',').map((s) => s.trim()).filter(Boolean);
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (selectors.some((sel) => child.matchesSingleSelector(sel))) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selectorString) {
    return this.querySelectorAll(selectorString)[0] || null;
  }
}

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'base']);

function parseAttributes(attrStr) {
  const attrs = [];
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = re.exec(attrStr)) !== null) {
    attrs.push([match[1], match[2] ?? match[3] ?? match[4] ?? '']);
  }
  return attrs;
}

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function createDocumentFromHtml(html, url = 'https://example.com/blog/clean-scraping') {
  const doc = {
    title: '',
    location: { href: url },
    body: null,
    createElement(tag) {
      return new Element(tag);
    },
    createTextNode(text) {
      return new TextNode(text);
    },
  };

  const root = new Element('html');
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*?)\s*(\/?)>|([^<]+)/g;
  let match;

  while ((match = tokenRe.exec(html)) !== null) {
    if (match[1]) {
      const closeTag = match[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName.toLowerCase() === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const el = new Element(tag);
      for (const [k, v] of parseAttributes(match[3] || '')) {
        el.setAttribute(k, decodeEntities(v));
      }
      stack[stack.length - 1].appendChild(el);
      if (!match[4] && !VOID_TAGS.has(tag)) {
        stack.push(el);
      }
    } else if (match[5]) {
      const parent = stack[stack.length - 1];
      parent.appendChild(new TextNode(decodeEntities(match[5])));
    }
  }

  const titleEl = root.querySelector('title');
  if (titleEl) doc.title = titleEl.textContent.trim();
  doc.body = root.querySelector('body') || root;

  const win = {
    location: { href: url },
    getComputedStyle(el) {
      const style = (el.getAttribute('style') || '').toLowerCase();
      const disp = style.match(/display\s*:\s*([^;]+)/)?.[1]?.trim() || 'block';
      const vis = style.match(/visibility\s*:\s*([^;]+)/)?.[1]?.trim() || 'visible';
      const op = style.match(/opacity\s*:\s*([^;]+)/)?.[1]?.trim() || '1';
      return { display: disp, visibility: vis, opacity: op };
    },
  };

  return { doc, win };
}

module.exports = { createDocumentFromHtml };
