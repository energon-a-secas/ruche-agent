// A small stand-in for the browser, enough for the console and board modules to render in Node with
// no dependencies: elements, text, attributes, dataset, bubbling events, focus, <details> and
// <dialog>, and compound selectors (tag, #id, .class, [attr], [attr="value"]). Not a test file:
// the test files import it before they import any page module.
// <html> is document.documentElement and holds <head> and <body>; CustomEvent carries `detail`.

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class Node {
  constructor() { this.parentNode = null; }
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === globalThis.document;
  }
  remove() {
    const p = this.parentNode;
    if (p) p.childNodes.splice(p.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
}

class Text extends Node {
  constructor(t) { super(); this.data = String(t); }
  get nodeType() { return 3; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}

function toNode(c) {
  return c instanceof Node ? c : new Text(String(c));
}

function parseCompound(sel) {
  const re = /^([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)"|=([\w-]+))?\]/y;
  const parts = [];
  let i = 0;
  while (i < sel.length) {
    re.lastIndex = i;
    const m = re.exec(sel);
    if (!m) throw new Error(`dom-shim: unsupported selector ${sel}`);
    if (m[1]) parts.push((e) => e.localName === m[1].toLowerCase());
    else if (m[2]) parts.push((e) => e.getAttribute('id') === m[2]);
    else if (m[3]) parts.push((e) => e.classList.contains(m[3]));
    else {
      const value = m[5] ?? m[6];
      parts.push((e) => e.hasAttribute(m[4]) && (value === undefined || e.getAttribute(m[4]) === value));
    }
    i = re.lastIndex;
  }
  return (e) => parts.every((p) => p(e));
}

function matcher(selector) {
  const list = selector.split(',').map((s) => s.trim()).filter(Boolean).map(parseCompound);
  return (e) => list.some((m) => m(e));
}

const BOOL = ['hidden', 'disabled', 'open', 'checked', 'required', 'selected'];

/** The nearest element before (-1) or after (1) `node` under the same parent, or null. */
function siblingOf(node, step) {
  const all = node.parentNode?.childNodes || [];
  for (let i = all.indexOf(node) + step; i >= 0 && i < all.length; i += step) {
    if (all[i] instanceof Element) return all[i];
  }
  return null;
}

class Element extends Node {
  constructor(tag) {
    super();
    this.localName = tag.toLowerCase();
    this.tagName = tag.toUpperCase();
    this.attrs = new Map();
    this.dataset = {};
    this.childNodes = [];
    this.listeners = new Map();
    this.style = {};
    this.value = '';
    const el = this;
    this.classList = {
      contains: (c) => (el.getAttribute('class') || '').split(/\s+/).includes(c),
      add: (...cs) => { for (const c of cs) if (!el.classList.contains(c)) el.className = `${el.className} ${c}`.trim(); },
      remove: (...cs) => { el.className = el.className.split(/\s+/).filter((x) => x && !cs.includes(x)).join(' '); },
      toggle: (c, on = !el.classList.contains(c)) => { if (on) el.classList.add(c); else el.classList.remove(c); return on; },
    };
  }

  setAttribute(k, v) {
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
    else this.attrs.set(k, String(v));
  }
  getAttribute(k) {
    if (k.startsWith('data-')) return Object.hasOwn(this.dataset, camel(k.slice(5))) ? this.dataset[camel(k.slice(5))] : null;
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  hasAttribute(k) { return this.getAttribute(k) !== null; }
  removeAttribute(k) {
    if (k.startsWith('data-')) delete this.dataset[camel(k.slice(5))];
    else this.attrs.delete(k);
  }

  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }

  get nodeType() { return 1; }
  get children() { return this.childNodes.filter((n) => n instanceof Element); }
  get nextElementSibling() { return siblingOf(this, 1); }
  get previousElementSibling() { return siblingOf(this, -1); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }

  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { this.replaceChildren(String(v)); }

  append(...nodes) {
    for (const c of nodes) {
      const n = toNode(c);
      n.remove();
      n.parentNode = this;
      this.childNodes.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...nodes) {
    for (const n of [...this.childNodes]) n.remove();
    this.append(...nodes);
  }

  matches(selector) { return matcher(selector)(this); }
  closest(selector) {
    const m = matcher(selector);
    for (let n = this; n instanceof Element; n = n.parentNode) if (m(n)) return n;
    return null;
  }
  querySelectorAll(selector) {
    const m = matcher(selector);
    const out = [];
    const walk = (n) => { for (const c of n.children) { if (m(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const l = this.listeners.get(type) || [];
    if (l.includes(fn)) l.splice(l.indexOf(fn), 1);
  }
  dispatchEvent(event) {
    event.target ??= this;
    for (let n = this; n; n = event.bubbles ? n.parentNode : null) {
      event.currentTarget = n;
      for (const fn of [...(n.listeners?.get(event.type) || [])]) fn.call(n, event);
      if (event.stopped) break;
    }
    return !event.defaultPrevented;
  }
  click() { this.dispatchEvent(new Event('click', { bubbles: true })); }

  focus() { if (this.isConnected) globalThis.document.activeElement = this; }
  blur() { if (globalThis.document.activeElement === this) globalThis.document.activeElement = globalThis.document.body; }
  getClientRects() { return this.isConnected && !this.hidden ? [{}] : []; }
  scrollIntoView() {}
  select() {}

  showModal() { this.open = true; }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
}

for (const name of BOOL) {
  Object.defineProperty(Element.prototype, name, {
    get() { return this.hasAttribute(name); },
    set(v) { if (v) this.setAttribute(name, ''); else this.removeAttribute(name); },
  });
}

class Event {
  constructor(type, { bubbles = false } = {}) {
    this.type = type;
    this.bubbles = bubbles;
    this.target = null;
    this.currentTarget = null;
    this.defaultPrevented = false;
    this.stopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

/** An event with a payload, as pages dispatch them: new CustomEvent(type, { detail, bubbles }). */
class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
}

class Document extends Element {
  constructor() {
    super('#document');
    this.documentElement = new Element('html');
    this.head = new Element('head');
    this.body = new Element('body');
    this.documentElement.append(this.head, this.body);
    this.append(this.documentElement);
    this.activeElement = this.body;
    this.visibilityState = 'visible';
  }
  get isConnected() { return true; }
  createElement(tag) { return new Element(tag); }
  createTextNode(t) { return new Text(t); }
  getElementById(id) { return this.querySelector(`#${id}`); }
}

function storage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
  };
}

/**
 * Install the globals. `meta` becomes <meta name content> tags in <head>; `routes` answers fetch:
 * a function (url, init) => body, or a map from a path (and query) to the body. Every call is kept
 * in `calls`.
 */
export function installDom({ meta = {}, routes = () => ({ ok: true }) } = {}) {
  const document = new Document();
  for (const [name, content] of Object.entries(meta)) {
    const m = document.createElement('meta');
    m.setAttribute('name', name);
    m.content = content;
    document.head.append(m);
  }
  const calls = [];
  const env = {
    document,
    calls,
    routes,
    /** Elements by id, created under <body> (tag defaults to div). */
    add(spec) {
      for (const [id, tag = 'div', parent] of spec) {
        const n = document.createElement(tag);
        n.id = id;
        (parent ? document.getElementById(parent) : document.body).append(n);
      }
    },
  };
  const globals = {
    document, Node, Element, Text, Event, CustomEvent,
    window: globalThis,
    sessionStorage: storage(),
    localStorage: storage(),
    fetch: async (url, init = {}) => {
      const u = new URL(url);
      calls.push({ method: init.method || 'GET', path: u.pathname + u.search, body: init.body ? JSON.parse(init.body) : undefined });
      const r = typeof env.routes === 'function' ? env.routes(u.pathname + u.search, init) : env.routes[u.pathname + u.search];
      const body = r === undefined ? { ok: false, error: { code: 'not_found', message: `no stub for ${u.pathname}${u.search}` } } : r;
      return { status: body.ok === false ? 404 : 200, headers: { get: (name) => body.headers?.[name] ?? null }, json: async () => body };
    },
  };
  // defineProperty, not assignment: some Node versions define a few of these as accessors.
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true });
  return env;
}

/** Let pending promise callbacks (fetch stubs, awaits in the modules) run. */
export async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}
