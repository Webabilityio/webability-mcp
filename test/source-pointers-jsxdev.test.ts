import './setup.ts'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { after, before, test } from 'node:test'

import { chromium, type Browser } from 'playwright'

import { collectSourcePointers, installJsxDevSourceHook } from '../src/sourcePointers.js'

let browser: Browser

before(async () => {
  const overridePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  browser = await chromium.launch({
    headless: true,
    ...(overridePath && existsSync(overridePath) ? { executablePath: overridePath } : {}),
  })
})

after(async () => {
  await browser?.close()
})

test('captures source from webpack chunk jsxDEV runtime even when element is frozen and has no _debugSource', async () => {
  const context = await browser.newContext()
  await installJsxDevSourceHook(context)
  const page = await context.newPage()
  await page.setContent('<button id="cta">Buy</button>')

  // String form avoids tsx/esbuild __name() injection inside page.evaluate callbacks.
  await page.evaluate(`(() => {
    const chunkQueue = (window.webpackChunk_N_E = []);
    let jsxRuntimeMod;
    chunkQueue.push([
      ['chunk-jsx'],
      {
        101: function (module) {
          module.exports = {
            jsxDEV: function (type, props) {
              return Object.freeze({ type: type, props: Object.assign({}, props) });
            },
          };
          jsxRuntimeMod = module.exports;
        },
      },
    ]);
    const mod = { exports: {} };
    chunkQueue[0][1][101](mod, mod.exports, function () { return {}; });
    const HeroButton = function HeroButton() {};
    const elObj = jsxRuntimeMod.jsxDEV(
      'button',
      { id: 'cta', children: 'Buy' },
      undefined,
      false,
      { fileName: 'src/components/HeroButton.tsx', lineNumber: 24, columnNumber: 7 },
      null,
    );
    const dom = document.getElementById('cta');
    dom.__reactProps$test = elObj.props;
    dom.__reactFiber$test = {
      type: 'button',
      memoizedProps: elObj.props,
      return: { type: HeroButton, memoizedProps: {}, return: null },
    };
  })()`)

  const pointers = await collectSourcePointers(page, ['#cta'])
  assert.deepEqual(pointers['#cta'], {
    framework: 'react',
    file: 'src/components/HeroButton.tsx',
    line: 24,
    column: 7,
    component: 'HeroButton',
  })
  await context.close()
})

test('captures source from React.createElement props.__source', async () => {
  const context = await browser.newContext()
  await installJsxDevSourceHook(context)
  const page = await context.newPage()
  await page.setContent('<a id="nav-link" href="/docs">Docs</a>')

  await page.evaluate(`(() => {
    window.React = {
      createElement: function (type, props) {
        return Object.freeze({ type: type, props: Object.assign({}, props) });
      },
    };
    const elem = window.React.createElement('a', {
      href: '/docs',
      __source: { fileName: 'src/components/NavBar.tsx', lineNumber: 12, columnNumber: 3 },
    });
    const dom = document.getElementById('nav-link');
    dom.__reactProps$ce = elem.props;
  })()`)

  const pointers = await collectSourcePointers(page, ['#nav-link'])
  assert.deepEqual(pointers['#nav-link'], {
    framework: 'react',
    file: 'src/components/NavBar.tsx',
    line: 12,
    column: 3,
  })
  await context.close()
})

test('falls back to React 19 _debugStack and skips node_modules frames', async () => {
  const context = await browser.newContext()
  await installJsxDevSourceHook(context)
  const page = await context.newPage()
  await page.setContent('<div id="card">Hi</div>')

  await page.evaluate(`(() => {
    const PricingCard = function PricingCard() {};
    const dom = document.getElementById('card');
    dom.__reactFiber$r19 = {
      type: 'div',
      memoizedProps: {},
      _debugStack: {
        stack: [
          'Error: react-stack-top-frame',
          '    at jsxDEV (webpack-internal:///./node_modules/react/jsx-dev-runtime.js:12:4)',
          '    at PricingCard (webpack-internal:///./src/app/PricingCard.tsx:48:9)',
        ].join('\\n'),
      },
      return: { type: PricingCard, memoizedProps: {}, return: null },
    };
  })()`)

  const pointers = await collectSourcePointers(page, ['#card'])
  assert.deepEqual(pointers['#card'], {
    framework: 'react',
    file: 'src/app/PricingCard.tsx',
    line: 48,
    column: 9,
    component: 'PricingCard',
  })
  await context.close()
})

test('preserves React <=18 _debugSource priority and Vue 3 __vueParentComponent', async () => {
  const context = await browser.newContext()
  await installJsxDevSourceHook(context)
  const page = await context.newPage()
  await page.setContent('<span id="r18">A</span><span id="vue3">B</span>')

  await page.evaluate(`(() => {
    const r18 = document.getElementById('r18');
    const LegacyBanner = function LegacyBanner() {};
    r18.__reactFiber$r18 = {
      type: 'span',
      _debugSource: { fileName: 'src/LegacyBanner.tsx', lineNumber: 5, columnNumber: 2 },
      _debugStack: { stack: 'Error\\n    at Other (src/Other.tsx:99:1)' },
      return: { type: LegacyBanner, return: null },
    };

    const vue3 = document.getElementById('vue3');
    vue3.__vueParentComponent = {
      type: { __file: 'src/components/VueBadge.vue', name: 'VueBadge' },
      parent: null,
    };
  })()`)

  const pointers = await collectSourcePointers(page, ['#r18', '#vue3'])
  assert.deepEqual(pointers['#r18'], {
    framework: 'react',
    file: 'src/LegacyBanner.tsx',
    line: 5,
    column: 2,
    component: 'LegacyBanner',
  })
  assert.deepEqual(pointers['#vue3'], {
    framework: 'vue',
    file: 'src/components/VueBadge.vue',
    component: 'VueBadge',
  })
  await context.close()
})
