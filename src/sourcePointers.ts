/**
 * Source pointers for scan findings (DEV-1089 item 4).
 *
 * Dev builds leave the component tree on the DOM: React ≤18 stores a fiber on
 * every host node (`__reactFiber$…`) whose `_debugSource` is the JSX call
 * site (babel / jsx-dev-runtime) and whose owner chain names the component;
 * Vue 3 stores `__vueParentComponent` with the SFC path in `type.__file`.
 * One page.evaluate reads all of them for every issue selector, so an agent
 * gets `src/Hero.tsx:12:5 (Hero)` without a round-trip through find_source.
 *
 * React 19 dropped `_debugSource`; there we still recover the component name.
 * Production builds carry neither — then `findSourceCandidates` (the
 * find_source token grep over `sourceRoot`) is the fallback.
 */
import { execFile } from 'child_process'
import { readdir, readFile, stat } from 'fs/promises'
import { join } from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export interface SourcePointer {
  file?: string
  line?: number
  column?: number
  component?: string
  framework?: 'react' | 'vue'
}

export interface InitScriptContext {
  addInitScript(script: string): Promise<unknown>
}

interface EvaluatePage {
  evaluate<R>(fn: (arg: string[]) => R, arg: string[]): Promise<R>
}

/**
 * Init script injected into scanned pages before app code runs.
 * Captures JSX source metadata passed to `jsxDEV` or `createElement` in a
 * WeakMap keyed by the element's `props` object (no DOM writes, no mutation
 * of frozen React 19 elements, zero leaks).
 */
export const JSX_DEV_SOURCE_HOOK_SCRIPT = String.raw`(() => {
  if (globalThis.__webabilityJsxHookInstalled) return;
  globalThis.__webabilityJsxHookInstalled = true;

  const sources = new WeakMap();
  globalThis.__webabilityJsxSources = sources;

  const recordSource = (target, src) => {
    if (!target || typeof target !== 'object' || !src || !src.fileName) return;
    sources.set(target, {
      fileName: String(src.fileName),
      lineNumber: typeof src.lineNumber === 'number' ? src.lineNumber : undefined,
      columnNumber: typeof src.columnNumber === 'number' ? src.columnNumber : undefined,
    });
  };

  const wrapJsxDev = (fn) => {
    if (typeof fn !== 'function' || fn.__waWrapped) return fn;
    const wrapped = function (type, props, key, isStaticChildren, source, self) {
      const result = fn.call(this, type, props, key, isStaticChildren, source, self);
      if (source && source.fileName) {
        recordSource(props, source);
        if (result && result.props && result.props !== props) {
          recordSource(result.props, source);
        }
      }
      return result;
    };
    wrapped.__waWrapped = true;
    return wrapped;
  };

  const wrapCreateElement = (fn) => {
    if (typeof fn !== 'function' || fn.__waWrapped) return fn;
    const wrapped = function (type, props) {
      const result = fn.apply(this, arguments);
      const src = props && props.__source;
      if (src && src.fileName) {
        recordSource(props, src);
        if (result && result.props && result.props !== props) {
          recordSource(result.props, src);
        }
      }
      return result;
    };
    wrapped.__waWrapped = true;
    return wrapped;
  };

  const wrapModuleExports = (mod) => {
    if (!mod || (typeof mod !== 'object' && typeof mod !== 'function')) return mod;
    try {
      const jsxDesc = Object.getOwnPropertyDescriptor(mod, 'jsxDEV');
      if (jsxDesc && typeof mod.jsxDEV === 'function' && !mod.jsxDEV.__waWrapped) {
        const w = wrapJsxDev(mod.jsxDEV);
        if (jsxDesc.writable) {
          mod.jsxDEV = w;
        } else if (jsxDesc.configurable) {
          Object.defineProperty(mod, 'jsxDEV', { value: w, writable: true, enumerable: jsxDesc.enumerable, configurable: true });
        }
      }
    } catch (e) {
      // Module namespace objects can be sealed or frozen; leave the export unwrapped.
      void e;
    }
    try {
      const ceDesc = Object.getOwnPropertyDescriptor(mod, 'createElement');
      if (ceDesc && typeof mod.createElement === 'function' && !mod.createElement.__waWrapped) {
        const w = wrapCreateElement(mod.createElement);
        if (ceDesc.writable) {
          mod.createElement = w;
        } else if (ceDesc.configurable) {
          Object.defineProperty(mod, 'createElement', { value: w, writable: true, enumerable: ceDesc.enumerable, configurable: true });
        }
      }
    } catch (e) {
      // Module namespace objects can be sealed or frozen; leave the export unwrapped.
      void e;
    }
    return mod;
  };

  globalThis.__webabilityWrapJsxRuntime = wrapModuleExports;

  const wrapFactory = (factory) => {
    if (typeof factory !== 'function' || factory.__waWrapped) return factory;
    const wrapped = function (module, exports, req) {
      const ret = factory.call(this, module, exports, req);
      if (module && module.exports) wrapModuleExports(module.exports);
      if (exports) wrapModuleExports(exports);
      return ret;
    };
    wrapped.__waWrapped = true;
    return wrapped;
  };

  const wrapChunkEntry = (chunk) => {
    if (!Array.isArray(chunk) || !chunk[1] || typeof chunk[1] !== 'object') return chunk;
    const modules = chunk[1];
    for (const id of Object.keys(modules)) {
      if (typeof modules[id] === 'function') {
        modules[id] = wrapFactory(modules[id]);
      }
    }
    return chunk;
  };

  const hookedArrays = new WeakSet();
  const hookChunkArray = (arr) => {
    if (!Array.isArray(arr) || hookedArrays.has(arr)) return arr;
    hookedArrays.add(arr);
    for (let i = 0; i < arr.length; i++) wrapChunkEntry(arr[i]);
    const origPush = arr.push;
    arr.push = function () {
      for (let i = 0; i < arguments.length; i++) {
        wrapChunkEntry(arguments[i]);
      }
      return origPush.apply(this, arguments);
    };
    return arr;
  };

  const hookExistingWebpackGlobals = () => {
    for (const key of Object.keys(globalThis)) {
      if (key.startsWith('webpackChunk') && Array.isArray(globalThis[key])) {
        hookChunkArray(globalThis[key]);
      }
    }
  };

  // Trap Next.js's default chunk array even if defined after this init script.
  let nextChunk = globalThis.webpackChunk_N_E;
  if (nextChunk) hookChunkArray(nextChunk);
  try {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'webpackChunk_N_E');
    if (!desc || desc.configurable) {
      Object.defineProperty(globalThis, 'webpackChunk_N_E', {
        configurable: true,
        enumerable: true,
        get() { return nextChunk; },
        set(val) {
          nextChunk = Array.isArray(val) ? hookChunkArray(val) : val;
        },
      });
    }
  } catch (e) {
    // Non-configurable global; rely on the DOMContentLoaded hook scan instead.
    void e;
  }

  let globalReact = globalThis.React;
  if (globalReact) wrapModuleExports(globalReact);
  try {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'React');
    if (!desc || desc.configurable) {
      Object.defineProperty(globalThis, 'React', {
        configurable: true,
        enumerable: true,
        get() { return globalReact; },
        set(val) {
          globalReact = wrapModuleExports(val);
        },
      });
    }
  } catch (e) {
    // Non-configurable global; rely on webpack factory wrapping instead.
    void e;
  }

  hookExistingWebpackGlobals();
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('DOMContentLoaded', hookExistingWebpackGlobals, { once: true });
  }
})();`

/** Install the non-mutating JSX source capture hook on a browser context. Never throws. */
export async function installJsxDevSourceHook(context: InitScriptContext): Promise<void> {
  try {
    await context.addInitScript(JSX_DEV_SOURCE_HOOK_SCRIPT)
  } catch {
    // Non-fatal: source pointers fall back to _debugSource, _debugStack, and token grep.
  }
}

/**
 * Runs in the browser. Kept as a SOURCE STRING, not a TS function: esbuild
 * (tsx / tsup keepNames) decorates inner functions with a `__name(...)` helper
 * that does not exist in the page, so a serialised function threw
 * ReferenceError and every pointer came back empty. `new Function` has no
 * such decoration.
 */
const READ_POINTERS_SOURCE = String.raw`
  const out = {};
  const nameOf = (t) => {
    if (!t) return undefined;
    if (typeof t === 'function') return t.displayName || t.name || undefined;
    if (typeof t === 'object') return t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || undefined;
    return undefined;
  };
  for (const sel of selectors) {
    let el = null;
    try { el = document.querySelector(sel); } catch (e) { el = null; }
    if (!el) continue;
    // React 16-19: fiber on the host node; _debugSource (<=18), jsxDEV WeakMap hook, or _debugStack (19).
    const ownKeys = Object.keys(el);
    const fiberKey = ownKeys.find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    const propsKey = ownKeys.find((k) => k.startsWith('__reactProps$'));
    const jsxSources = globalThis.__webabilityJsxSources;
    const parseDebugStack = (stack) => {
      if (typeof stack !== 'string') return undefined;
      const lines = stack.split('\n');
      for (const line of lines) {
        if (!line || line.includes('node_modules') || line.includes('react-dom') || line.includes('react-jsx') || line.includes('<anonymous>')) continue;
        const m = line.match(/(?:\(|at\s+)(?:webpack-internal:\/\/\/\.?\/?|file:\/\/)?([^\s()]+?):(\d+):(\d+)\)?$/);
        if (!m) continue;
        return { fileName: m[1], lineNumber: Number(m[2]), columnNumber: Number(m[3]) };
      }
      return undefined;
    };
    if (fiberKey) {
      let node = el[fiberKey];
      let src = jsxSources && propsKey ? jsxSources.get(el[propsKey]) : undefined;
      let component; let hops = 0;
      while (node && hops < 50) {
        if (!src && node._debugSource) src = node._debugSource;
        if (!src && jsxSources && node.memoizedProps) src = jsxSources.get(node.memoizedProps);
        if (!src && node._debugStack && node._debugStack.stack) {
          // A server component's stack names a compiled server chunk, and past
          // React's 10,000-element cap every element shares one stack inside
          // React. Neither is this element's source, nor is a parent's file:
          // name no file (fixGates.ts says which case it is).
          if (/:\/\/React\/|UnknownOwner/.test(node._debugStack.stack)) src = {};
          else src = parseDebugStack(node._debugStack.stack);
        }
        if (!component && typeof node.type !== 'string') { const n = nameOf(node.type); if (n) component = n; }
        if (src && component) break;
        node = node._debugOwner || node.return;
        hops++;
      }
      if (src || component) {
        const p = { framework: 'react' };
        if (src && src.fileName) p.file = String(src.fileName);
        if (src && typeof src.lineNumber === 'number') p.line = src.lineNumber;
        if (src && typeof src.columnNumber === 'number') p.column = src.columnNumber;
        if (component) p.component = component;
        out[sel] = p;
        continue;
      }
    } else if (jsxSources && propsKey) {
      const src = jsxSources.get(el[propsKey]);
      if (src && src.fileName) {
        const p = { framework: 'react', file: String(src.fileName) };
        if (typeof src.lineNumber === 'number') p.line = src.lineNumber;
        if (typeof src.columnNumber === 'number') p.column = src.columnNumber;
        out[sel] = p;
        continue;
      }
    }
    // Vue 3 dev build: __vueParentComponent with the SFC path in type.__file.
    let vnode = el.__vueParentComponent; let vhops = 0;
    while (vnode && vhops < 50) {
      const t = vnode.type;
      if (t && (t.__file || t.name || t.__name)) {
        const p = { framework: 'vue' };
        if (t.__file) p.file = String(t.__file);
        const n = t.name || t.__name;
        if (n) p.component = String(n);
        out[sel] = p;
        break;
      }
      vnode = vnode.parent; vhops++;
    }
  }
  return out;
`
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const readPointersInPage = new Function('selectors', READ_POINTERS_SOURCE) as (selectors: string[]) => Record<string, SourcePointer>

/**
 * True for component names that tell an agent nothing: minifier output
 * ("c", "Kt", "eB" — any 1-2 char name) and framework
 * internals ("__next_root_layout_boundary__"). Production React builds name
 * every owner like this (demo.vercel.store, 2026-10-03).
 */
export function looksMinified(name: string): boolean {
  if (name.startsWith('__')) return true
  // Terser mangles to mixed case too ("Kt", "eB", "A"); no real component
  // name is two characters or fewer often enough to be worth the noise.
  return name.length <= 2
}

/** Read framework source pointers for the given selectors. Never throws. */
export async function collectSourcePointers(page: EvaluatePage, selectors: string[]): Promise<Record<string, SourcePointer>> {
  const unique = [...new Set(selectors.filter((s) => typeof s === 'string' && s.length > 0))]
  if (unique.length === 0) return {}
  try {
    const raw = await page.evaluate(readPointersInPage, unique)
    const out: Record<string, SourcePointer> = {}
    for (const [sel, p] of Object.entries(raw ?? {})) {
      const clean: SourcePointer = {}
      if (p.file) clean.file = p.file
      if (typeof p.line === 'number') clean.line = p.line
      if (typeof p.column === 'number') clean.column = p.column
      if (p.component && !looksMinified(String(p.component))) clean.component = String(p.component)
      // A pointer with neither a file nor a usable component name is noise.
      if (!clean.file && !clean.component) continue
      if (p.framework) clean.framework = p.framework
      out[sel] = clean
    }
    return out
  } catch {
    return {}
  }
}

/** `src/Hero.tsx:12:5 (Hero)` — the AccessLint/DevTools-style one-liner. */
export function formatSource(p: SourcePointer): string {
  const loc = p.file ? `${p.file}${p.line !== undefined ? `:${p.line}` : ''}${p.line !== undefined && p.column !== undefined ? `:${p.column}` : ''}` : ''
  const comp = p.component ? `(${p.component})` : ''
  return [loc, comp].filter(Boolean).join(' ')
}

/** Identifying tokens in a selector — ids, long class names, attribute values. */
export function selectorTokens(selector: string): string[] {
  const tokens: string[] = []
  const idMatch = selector.match(/#([\w-]+)/)
  if (idMatch) tokens.push(idMatch[1]!)
  const classMatches = selector.match(/\.[\w\\/-]+/g)
  if (classMatches) classMatches.forEach((c) => {
    const cleaned = c.replace(/^\./, '').replace(/\\/g, '')
    if (cleaned.length > 3) tokens.push(cleaned)
  })
  // Attribute selectors carry the most stable, human-authored, verbatim-searchable
  // tokens (e.g. [data-testid="foo"], [aria-label="Some Label"], [name="bar"]).
  const attrRegex = /\[\s*[\w:-]+\s*(?:[~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*(?:[iIsS]\s*)?\]/g
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrRegex.exec(selector)) !== null) {
    const value = attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? ''
    value.split(/\s+/).forEach((word) => {
      const cleaned = word.trim()
      if (cleaned.length > 3 && !tokens.includes(cleaned)) tokens.push(cleaned)
    })
  }
  return tokens
}

/** Files under rootDir that mention the selector's tokens (the find_source grep). */
export async function findSourceCandidates(selector: string, rootDir: string): Promise<string[]> {
  const tokens = selectorTokens(selector)
  if (tokens.length === 0) return []
  const matches = new Set<string>()
  for (const token of tokens.slice(0, 5)) {
    // Never let a token be parsed as a flag (argument injection); `--` stops rg flag parsing.
    if (token.startsWith('-')) continue
    if (!rgAvailable) {
      for (const f of await walkGrep(token, rootDir)) matches.add(f)
      continue
    }
    try {
      const { stdout } = await execFileAsync('rg', [
        '-l',
        '--type-add', 'web:*.{tsx,jsx,ts,js,vue,svelte,html,php,astro}',
        '-t', 'web',
        '--max-count', '10',
        '--',
        token,
        rootDir,
      ], { timeout: 5000 })
      stdout.split('\n').filter(Boolean).forEach((f) => matches.add(f))
    } catch (err) {
      // ripgrep not installed (e.g. a bare CI runner or a user machine):
      // fall back to a Node walk for this and every later token.
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        rgAvailable = false
        for (const f of await walkGrep(token, rootDir)) matches.add(f)
      }
      // Otherwise: no matches for this token (rg exits 1), continue
    }
  }
  return Array.from(matches).slice(0, 10)
}

let rgAvailable = true

const WEB_EXT = /\.(tsx|jsx|ts|js|vue|svelte|html|php|astro)$/
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage'])
const WALK_MAX_FILES = 5000
const WALK_MAX_FILE_BYTES = 1_000_000
const WALK_MAX_TOTAL_BYTES = 50_000_000
const WALK_BUDGET_MS = 5000
const WALK_CACHE_MS = 30_000

type WebFile = { path: string; text: string }
const walkCache = new Map<string, { at: number; files: Promise<WebFile[]> }>()

/**
 * Node fallback for rg: read the project's web files ONCE per root (cached
 * 30 s, so every token of every selector in one scan shares one walk), with
 * file-count, byte and time caps.
 */
function loadWebFiles(rootDir: string): Promise<WebFile[]> {
  const hit = walkCache.get(rootDir)
  if (hit && Date.now() - hit.at < WALK_CACHE_MS) return hit.files
  const files = (async () => {
    const out: WebFile[] = []
    const stack = [rootDir]
    const deadline = Date.now() + WALK_BUDGET_MS
    let bytes = 0
    while (stack.length > 0 && out.length < WALK_MAX_FILES && Date.now() < deadline) {
      const dir = stack.pop()!
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        const p = join(dir, e.name)
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) stack.push(p)
        } else if (e.isFile() && WEB_EXT.test(e.name)) {
          try {
            const size = (await stat(p)).size
            if (size > WALK_MAX_FILE_BYTES || bytes + size > WALK_MAX_TOTAL_BYTES) continue
            bytes += size
            out.push({ path: p, text: await readFile(p, 'utf8') })
          } catch {
            // unreadable file, skip
          }
          if (out.length >= WALK_MAX_FILES) break
        }
      }
    }
    return out
  })()
  walkCache.set(rootDir, { at: Date.now(), files })
  return files
}

async function walkGrep(token: string, rootDir: string): Promise<string[]> {
  const files = await loadWebFiles(rootDir)
  const found: string[] = []
  for (const f of files) {
    if (f.text.includes(token)) found.push(f.path)
    if (found.length >= 10) break
  }
  return found
}
