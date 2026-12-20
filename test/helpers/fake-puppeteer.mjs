// MOCKED: stands in for @cloudflare/puppeteer / real Browser Rendering
// infrastructure, which this test suite must not touch (quota is exhausted
// and must not be consumed further - see Task 4 instructions). This tests
// how agent.ts drives and reacts to a browser, not whether a real remote
// Chrome session or the real Cloudflare.getLiveView API behaves a given
// way - those were verified live in Task 2/3 against the real account.

export function makeFakePage(opts = {}) {
  const calls = { type: [], select: [], click: [], evaluate: [] };
  let url = opts.url ?? "https://tapin.test/portal/expense";

  return {
    calls,
    url: () => url,
    setUrl(v) {
      url = v;
    },
    async goto(target) {
      if (opts.gotoThrows) throw new Error(opts.gotoThrows);
      url = target;
    },
    async type(selector, text) {
      calls.type.push([selector, text]);
    },
    async select(selector, value) {
      calls.select.push([selector, value]);
    },
    async click(selector) {
      calls.click.push(selector);
      if (opts.onClick) {
        const next = opts.onClick(selector);
        if (next) url = next;
      }
    },
    async evaluate(_fn, ...args) {
      calls.evaluate.push(args);
    },
    async waitForSelector() {
      if (opts.waitForSelectorThrows) throw new Error(opts.waitForSelectorThrows);
    },
    async waitForNavigation() {},
    async createCDPSession() {
      return {
        async send(method) {
          if (method === "Cloudflare.getLiveView") {
            if (opts.getLiveViewThrows) throw new Error(opts.getLiveViewThrows);
            return { devtoolsFrontendUrl: opts.liveViewUrl ?? "https://live.browser.run/ui/view?mock-redacted" };
          }
          throw new Error(`fake page: unexpected CDP method ${method}`);
        },
      };
    },
    accessibility: {
      async snapshot() {
        return opts.axSnapshot ?? { role: "WebArea", name: "mock page", children: [] };
      },
    },
    async $eval(selector) {
      if (selector === "body") return opts.tapinStatus ?? null;
      if (selector === "[data-tapin-page='complete']") {
        if (opts.receiptRef === undefined) throw new Error("fake page: no completion marker present");
        return opts.receiptRef;
      }
      throw new Error(`fake page: unexpected $eval selector ${selector}`);
    },
  };
}

export function makeFakeBrowser(opts = {}) {
  const calls = { disconnect: 0, close: 0 };
  const page = opts.page ?? makeFakePage(opts);
  const pages = opts.pages ?? [page];

  return {
    calls,
    page,
    sessionId: () => opts.sessionId ?? "fake-session-id-0001",
    async newPage() {
      return page;
    },
    async pages() {
      return pages;
    },
    async disconnect() {
      calls.disconnect += 1;
      if (opts.disconnectThrows) throw new Error(opts.disconnectThrows);
    },
    async close() {
      calls.close += 1;
      if (opts.closeThrows) throw new Error(opts.closeThrows);
    },
  };
}

/**
 * Builds { browser, moduleExports } - moduleExports is shaped for
 * mock.module('@cloudflare/puppeteer', { exports: moduleExports }); browser
 * is the same shared fake Browser instance so a test can assert on
 * browser.calls after driving the agent through launch()/connect().
 */
export function makeFakePuppeteerExports(opts = {}) {
  const browser = opts.browser ?? makeFakeBrowser(opts);
  return {
    browser,
    moduleExports: {
      default: {
        async launch() {
          if (opts.launchThrows) throw new Error(opts.launchThrows);
          return browser;
        },
        async connect() {
          if (opts.connectThrows) throw new Error(opts.connectThrows);
          return browser;
        },
      },
    },
  };
}
