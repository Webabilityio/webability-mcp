/**
 * What an agent should know before it edits source for a finding. Every field is
 * set from something the scan measured, and is absent when nothing was: a
 * default of "reproduced" or "low" would be a claim nobody checked.
 *
 *   unmappable               why the finding has no source file
 *   reproductionStatus       only with `recheck`: did a second load show it again
 *   falsePositiveLikelihood  which evidence stands behind the finding (likelihoodOf)
 *   autoRemediated           only with `recheck`: gone when our live fixes run
 *   doNotPropose             the reason a source fix should not be proposed
 */
import type { IssueRow } from './outputControls.js'
import { findingKey, nameFamilyKey } from './scanShaping.js'

export type Unmappable = 'pageShell' | 'thirdPartyIframe' | 'shadowDom' | 'cmsRendered' | 'rsc' | 'ownerStackCap'

export interface FixGates {
  unmappable?: Unmappable
  reproductionStatus?: 'reproduced' | 'intermittent'
  falsePositiveLikelihood?: 'low' | 'medium' | 'high'
  autoRemediated?: true
  doNotPropose?: 'thirdPartyIframe' | 'intermittent'
}

/** What the page says about one element, read while it is open. */
export interface ElementFacts {
  unmappable?: Exclude<Unmappable, 'thirdPartyIframe'>
  /** Inside a frame from another organisation's host. Sibling hosts under one domain are not claimed. */
  thirdParty?: true
  /** Indexes of the asked `within` selectors that hold the element. */
  within: number[]
  /** The element's own opening tag. */
  tag?: string
}

interface EvaluatePage {
  evaluate<R>(fn: (arg: any) => R, arg: unknown): Promise<R>
}

/**
 * Walk one finding selector. Steps are joined with ` >>> ` where they cross a
 * frame or an open shadow root (core axeTargetToSelector). Source strings, not
 * functions: see READ_POINTERS_SOURCE in sourcePointers.ts.
 */
const WALK_SOURCE = String.raw`
  const walk = (selector) => {
    let root = document, el = null, shadow = false, frameHost;
    const hosts = [];
    const steps = selector.split(' >>> ');
    for (let n = 0; n < steps.length; n++) {
      try { el = root.querySelector(steps[n]); } catch (e) { el = null; }
      if (!el) return { el: null, hosts, shadow, frameHost };
      hosts.push(el);
      if (n === steps.length - 1) break;
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        if (frameHost === undefined) { try { frameHost = new URL(el.src || el.getAttribute('data-src') || '', document.baseURI).hostname; } catch (e) { frameHost = ''; } }
        try { root = el.contentDocument; } catch (e) { root = null; }
      } else { root = el.shadowRoot; shadow = shadow || !!root; }
      if (!root) return { el: null, hosts, shadow, frameHost };
    }
    return { el, hosts, shadow, frameHost };
  };
  const openTag = (el) => el.cloneNode(false).outerHTML.slice(0, 2000);
`

const READ_FACTS_SOURCE = String.raw`
  ${WALK_SOURCE}
  const fiberOf = (node) => { const k = Object.keys(node).find((x) => x.startsWith('__reactFiber$') || x.startsWith('__reactInternalInstance$')); return k ? node[k] : undefined; };
  const reactReason = (el) => {
    let node = el, fiber;
    while (node && !(fiber = fiberOf(node))) node = node.parentElement;
    if (!fiber) return undefined;
    if (node !== el) return fiber.memoizedProps && fiber.memoizedProps.dangerouslySetInnerHTML ? 'cmsRendered' : undefined;
    const stack = String((fiber._debugStack && fiber._debugStack.stack) || '');
    // about://React/<environment>/…: Server, Cache, Prerender.
    if (stack.includes('://React/')) return 'rsc';
    // React stops recording owners after 10,000 elements and hands every later one this shared stack.
    if (stack.includes('UnknownOwner')) return 'ownerStackCap';
    return undefined;
  };
  const site = (h) => h.toLowerCase().split('.').slice(-2).join('.');
  const SHELL = ['HTML', 'HEAD', 'BODY', 'TITLE', 'META'];
  const out = {}, bad = [];
  arg.within.forEach((sel, n) => { if (sel) { try { document.querySelector(sel); } catch (e) { bad.push(n); } } });
  for (const selector of arg.selectors) {
    const w = walk(selector);
    const fact = { within: [] };
    if (w.frameHost && site(w.frameHost) !== site(location.hostname)) fact.thirdParty = true;
    if (w.el) {
      fact.tag = openTag(w.el);
      const why = SHELL.includes(w.el.tagName) ? 'pageShell' : reactReason(w.el) || (w.shadow ? 'shadowDom' : undefined);
      if (why && w.frameHost === undefined) fact.unmappable = why;
    }
    arg.within.forEach((sel, n) => { if (sel && !bad.includes(n) && w.hosts.some((h) => h.closest(sel))) fact.within.push(n); });
    out[selector] = fact;
  }
  return { facts: out, bad };
`

const STILL_THERE_SOURCE = String.raw`
  ${WALK_SOURCE}
  const found = arg.found.map((f) => ({ ...f, el: walk(f.selector).el }));
  return arg.targets.filter((t) => {
    const el = walk(t.selector).el;
    if (!el || openTag(el) === t.tag) return false;
    return !found.some((f) => (f.el === el || f.selector === t.selector) && (f.family === t.family || f.wcag.some((c) => t.wcag.includes(c))));
  }).map((t) => t.id);
`
/* eslint-disable @typescript-eslint/no-implied-eval */
const readFactsInPage = new Function('arg', READ_FACTS_SOURCE) as (arg: any) => { facts: Record<string, ElementFacts>; bad: number[] }
const remediatedInPage = new Function('arg', STILL_THERE_SOURCE) as (arg: any) => string[]
/* eslint-enable @typescript-eslint/no-implied-eval */

/** Never throws: with no facts, no gate is claimed and nothing is suppressed by selector. */
export async function readElementFacts(page: EvaluatePage, selectors: readonly string[], within: readonly (string | undefined)[] = []): Promise<{ facts: Record<string, ElementFacts>; bad: number[] }> {
  try {
    return await page.evaluate(readFactsInPage, { selectors: [...new Set(selectors)], within: within.map((w) => w ?? null) })
  } catch {
    return { facts: {}, bad: [] }
  }
}

type Finding = IssueRow & { id: string; alsoReportedAs?: string[] }
type Raw = Pick<IssueRow, 'type' | 'wcag' | 'selector'>
const criteria = (i: { wcag?: string }) => String(i.wcag ?? '').split(/[,\s]+/).filter(Boolean)
const family = (i: Raw) => (nameFamilyKey(i) ? 'name' : String(i.type))

/**
 * Findings our live fixes already handle for visitors, read on a page those
 * fixes have finished patching. All three must hold: the element is still
 * there, its own tag changed, and nothing on it fails the same rule or
 * criterion. A criterion some rule could not decide on that page (`undecided`)
 * is never claimed. A finding that is only missing proves nothing.
 */
export async function remediatedFindings(page: EvaluatePage, before: readonly (Raw & { id: string })[], facts: Record<string, ElementFacts>, after: readonly Raw[], undecided: readonly { wcag: string }[]): Promise<Set<string>> {
  const open = new Set(undecided.flatMap(criteria))
  const shape = (i: Raw) => ({ selector: String(i.selector), family: family(i), wcag: criteria(i) })
  const targets = before.filter((i) => facts[i.selector!]?.tag && !criteria(i).some((c) => open.has(c))).map((i) => ({ ...shape(i), id: i.id, tag: facts[i.selector!]!.tag }))
  try {
    return new Set(await page.evaluate(remediatedInPage, { targets, found: after.map(shape) }))
  } catch {
    return new Set()
  }
}

export interface GateEvidence {
  facts: Record<string, ElementFacts>
  /** Engine behind each raw finding id. */
  engines: ReadonlyMap<string, string>
  /** Raw finding ids in `judged[]`: undecided by the engines, settled after. */
  judged: ReadonlySet<string>
  /** Findings of the second load, merged like the first. Absent: not rechecked. */
  second?: readonly IssueRow[]
  remediated?: ReadonlySet<string>
}

/**
 * high: a second load did not show it. low: both engines reported it. medium:
 * the engines could not decide, and a pixel measurement or the AI judge did
 * (`judged[]`). Otherwise nothing is claimed: coming back on a second load
 * shows a finding is stable, not that the rule is right.
 */
function likelihoodOf(ids: string[], e: GateEvidence, repro: FixGates['reproductionStatus']): FixGates['falsePositiveLikelihood'] {
  if (repro === 'intermittent') return 'high'
  const measured = ids.filter((id) => !e.judged.has(id))
  if (new Set(measured.map((id) => e.engines.get(id)).filter(Boolean)).size > 1) return 'low'
  return measured.length === 0 ? 'medium' : undefined
}

/**
 * Did each finding come back on the second load? A selector is only as stable as
 * the rest of the page: one more button elsewhere turns `button` into
 * `.in-shadow`, and the same element then looks gone. So a finding whose key is
 * missing is matched by its markup, and while a finding of its kind on the second
 * load is still unexplained, nothing is claimed.
 */
function reproductionOf(first: readonly IssueRow[], second: readonly IssueRow[]): FixGates['reproductionStatus'][] {
  const left = [...second]
  const take = (same: (s: IssueRow) => boolean): boolean => {
    const at = left.findIndex(same)
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  }
  const byKey = first.map((i) => take((s) => findingKey(s) === findingKey(i)))
  const back = first.map((i, n) => byKey[n] || (!!i.html && take((s) => s.html === i.html && family(s) === family(i))))
  return first.map((i, n) => (back[n] ? 'reproduced' : left.some((s) => family(s) === family(i)) ? undefined : 'intermittent'))
}

export function withGates<T extends Finding>(list: readonly T[], e: GateEvidence): (T & FixGates)[] {
  const repro = e.second ? reproductionOf(list, e.second) : undefined
  return list.map((i, n) => {
    const ids = [i.id, ...(i.alsoReportedAs ?? [])]
    const fact = e.facts[i.selector!]
    const foreign = fact?.thirdParty === true
    const unmappable = i.source?.file ? undefined : foreign ? 'thirdPartyIframe' : fact?.unmappable
    const reproductionStatus = repro?.[n]
    const falsePositiveLikelihood = likelihoodOf(ids, e, reproductionStatus)
    const autoRemediated = reproductionStatus === 'reproduced' && ids.every((id) => e.remediated?.has(id) && !e.judged.has(id))
    const doNotPropose = foreign ? 'thirdPartyIframe' : reproductionStatus === 'intermittent' ? 'intermittent' : undefined
    return {
      ...i,
      ...(unmappable ? { unmappable } : {}),
      ...(reproductionStatus ? { reproductionStatus } : {}),
      ...(falsePositiveLikelihood ? { falsePositiveLikelihood } : {}),
      ...(autoRemediated ? { autoRemediated } : {}),
      ...(doNotPropose ? { doNotPropose } : {}),
    } as T & FixGates
  })
}

/** Site labels (siteFramework.ts) whose pages come from CMS templates, not a repo's components. */
const CMS_SITES = new Set(['wordpress', 'shopify', 'drupal', 'joomla', 'wix', 'squarespace', 'webflow', 'mediawiki', 'ghost'])

/** On a page built from a CMS theme, an element with no other reason comes from that theme. */
export function markCmsRendered(facts: Record<string, ElementFacts>, framework: string | undefined): void {
  if (!CMS_SITES.has(framework ?? '')) return
  for (const f of Object.values(facts)) if (f.tag) f.unmappable ??= 'cmsRendered'
}
