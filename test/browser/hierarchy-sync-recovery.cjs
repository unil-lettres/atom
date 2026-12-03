/* Isolated browser regression: real AtoM JS, jQuery and jsTree; synthetic HTTP.
 * Run with node test/browser/hierarchy-sync-recovery.cjs.
 * PLAYWRIGHT_MODULE may point to an existing Playwright install; CHROME_PATH
 * selects a local browser. No application server, accounts or data are used.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = path.resolve(__dirname, "../..");
const source = process.env.ATOM_TREE_SCRIPT || path.join(root, "js/fullWidthTreeView.js");
const assets = {
  jquery: require.resolve("jquery/dist/jquery.js"),
  jqueryui: require.resolve("jquery-ui-dist/jquery-ui.js"),
  bootstrap: require.resolve("bootstrap/dist/js/bootstrap.bundle.js"),
  jstree: require.resolve("jstree/dist/jstree.js"),
  qubit: path.join(root, "js/qubit.js"),
  pager: path.join(root, "js/pager.js"),
  treepager: path.join(root, "js/treeViewPager.js"),
  types: path.join(root, "js/treeviewTypes.js"),
  tree: source,
};
const messages = {
  en: "The hierarchy check could not be completed. You can continue browsing, but moving records is disabled. Reload the page to try again.",
  fr: "La vérification de l’arborescence n’a pas abouti. Vous pouvez poursuivre la consultation, mais le déplacement des notices est désactivé. Rechargez la page pour réessayer.",
};
const leaf = (id, disabled = false) => ({ id, text: id, a_attr: { href: "/" + id }, state: { disabled } });
const children = () => [leaf("a"), leaf("b"), leaf("locked", true)];
const nodes = () => [{ id: "root", text: "Root", total: 2, a_attr: { href: "/root" }, state: { opened: true }, children: [
  { id: "branch", text: "Branch", a_attr: { href: "/branch" }, state: { opened: true }, children: children() },
  { id: "other", text: "Other", a_attr: { href: "/other" }, state: { opened: true }, children: [leaf("c")] },
] }];
const html = (lang = "en", title = "Synthetic archive") => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"></head><body class="index">
<div id="wrapper"><main id="main-column"><h1>${title}</h1><div class="row">Synthetic record</div></main></div>
<div id="fullwidth-treeview-active" data-treeview-alert-close="Close" hidden>
<input id="fullwidth-treeview-more-button" data-label="%1% more"><input id="fullwidth-treeview-reset-button">
<span id="fullwidth-treeview-configuration" data-collection-url="/root" data-items-per-page="20" data-enable-dnd="yes" data-collapse-enabled="no" data-opened-text="Hide hierarchy" data-closed-text="Show hierarchy" data-sync-error-text="${messages[lang]}"></span></div>
${Object.keys(assets).map(k => `<script src="/assets/${k}"></script>`).join("")}</body></html>`;
let moveRequests = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/assets/")) {
    const file = assets[url.pathname.slice(8)];
    if (!file) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", "application/javascript"); res.end(fs.readFileSync(file));
  } else if (url.pathname === "/a/informationobject/fullWidthTreeViewMove" && req.method === "POST") {
    moveRequests++;
    res.setHeader("Content-Type", "application/json");
    res.writeHead(201).end(JSON.stringify({ success: "Synthetic move completed" }));
  } else if (url.pathname.endsWith("/informationobject/fullWidthTreeView")) {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(url.searchParams.get("firstLoad") === "true" ? { nodes: nodes() } : children()));
  } else if (url.pathname === "/favicon.ico") { res.writeHead(204).end();
  } else if (["/fixture", "/a", "/b", "/c"].includes(url.pathname)) {
    res.setHeader("Content-Type", "text/html"); res.end(html(url.searchParams.get("lang") || "en", url.pathname === "/fixture" ? "Synthetic archive" : "Record " + url.pathname.slice(1)));
  } else { res.writeHead(404).end(); }
});
let context;
const report = { synthetic: true, tests: [], pageErrors: [] };
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "atom195-sync-browser-"));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function state(page, id) { return page.evaluate(id => $("#fullwidth-treeview").jstree(true).get_node(id).state.disabled, id); }
async function dragAllowed(page) { return page.evaluate(() => { const t = $("#fullwidth-treeview").jstree(true); return t.settings.dnd.is_draggable([t.get_node("a")]); }); }
async function ready(page, base, lang = "en", authenticated = true) {
  await context.clearCookies();
  if (authenticated) await context.addCookies([{ name: "atom_authenticated", value: "1", url: base }]);
  await page.goto(base + "/fixture?lang=" + lang);
  await page.waitForFunction(() => $("#fullwidth-treeview").jstree(true)?.get_node("a"));
  await page.waitForFunction(() => $("#fullwidth-treeview").is(":visible"));
}
async function test(name, fn) {
  const page = await context.newPage(); page.setDefaultTimeout(5000);
  page.on("pageerror", e => report.pageErrors.push({ test: name, message: e.message }));
  try { await fn(page); report.tests.push({ name, passed: true }); }
  catch (e) { report.tests.push({ name, passed: false, error: e.message }); }
  finally { await page.close(); }
}
(async () => {
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    context = await chromium.launchPersistentContext(profile, { headless: true, executablePath: process.env.CHROME_PATH, serviceWorkers: "block", viewport: { width: 1200, height: 900 } });
    await context.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    if (process.env.ATOM_BASELINE_SCRIPT) {
      await test("baseline reproduces persistent grey nodes after 429", async page => {
        await page.route("**/assets/tree", route => route.fulfill({ contentType: "application/javascript", body: fs.readFileSync(process.env.ATOM_BASELINE_SCRIPT, "utf8") }));
        await page.route("**/informationobject/fullWidthTreeViewSync", route => route.fulfill({ status: 429, contentType: "application/json", body: '{}' }));
        await ready(page, base);
        const response = page.waitForResponse(/fullWidthTreeViewSync$/);
        await page.locator("#a_anchor").hover(); await response; await delay(100);
        assert.equal(await state(page, "a"), true);
        assert.equal(await state(page, "branch"), true);
        assert.equal(await page.locator(".alert-warning").count(), 0);
      });
    }
    for (const scenario of ["429", "500", "401", "network", "malformed", "invalid", "null", "repair-failed"]) {
      await test("recover " + scenario, async page => {
        let calls = 0;
        await page.route("**/informationobject/fullWidthTreeViewSync", async route => {
          calls++;
          if (scenario === "network") return route.abort("failed");
          const status = Number(scenario) || 200;
          const body = scenario === "malformed" ? "<html>Login</html>" : scenario === "null" ? "null" : scenario === "repair-failed" ? '{"checked":true,"repair_successful":false}' : '{}';
          await route.fulfill({ status, contentType: "application/json", body });
        });
        await ready(page, base, "fr");
        await page.locator("#a_anchor").hover();
        await page.waitForFunction(() => !$("#fullwidth-treeview").jstree(true).get_node("a").state.disabled);
        assert.equal(await state(page, "branch"), false);
        assert.equal(await state(page, "locked"), true, "pre-existing lock preserved");
        assert.equal(await dragAllowed(page), false, "uncertain ordering blocks dragging");
        assert.equal(await page.locator(".alert-warning").innerText(), messages.fr);
        await page.locator("#c_anchor").hover(); await page.locator("#a_anchor").hover();
        await delay(50); assert.equal(calls, 1, "no automatic retries after failure");
        const moved = await page.evaluate(() => $("#fullwidth-treeview").jstree(true).move_node("a", "branch", 2));
        assert.equal(moved, false, "move callback also respects failed sync");
        await page.locator("#a_anchor").click();
        await page.waitForFunction(() => document.querySelector("#main-column h1").textContent === "Record a");
      });
    }
    for (const response of [{ checked: true }, { checked: false }, { checked: true, repair_successful: true }]) {
      await test("successful check " + JSON.stringify(response), async page => {
        let calls = 0, held;
        await page.route("**/informationobject/fullWidthTreeViewSync", route => { calls++; held = route; });
        await ready(page, base);
        await page.locator("#a_anchor").hover();
        await page.waitForFunction(() => $("#fullwidth-treeview").jstree(true).get_node("a").state.disabled);
        assert.equal(await dragAllowed(page), false, "no move while check is pending");
        await page.locator("#c_anchor").hover(); await delay(50);
        assert.equal(calls, 1, "serialize checks across branches");
        await page.mouse.move(1150, 850);
        await page.evaluate(() => $("#fullwidth-treeview").one("refresh_node.jstree", () => window.fixtureRefreshed = true));
        await held.fulfill({ contentType: "application/json", body: JSON.stringify(response) });
        if (response.repair_successful) await page.waitForFunction(() => window.fixtureRefreshed === true);
        await page.waitForFunction(() => {const t=$("#fullwidth-treeview").jstree(true);return t.get_node("a") && !t.get_node("a").state.disabled;});
        assert.equal(await state(page, "locked"), true);
        assert.equal(await dragAllowed(page), true);
        assert.equal(await page.locator(".alert-warning").count(), 0);
        await page.locator("#a_anchor").hover(); await delay(50); assert.equal(calls, 1);
        const before = moveRequests;
        const moved = await page.evaluate(() => $("#fullwidth-treeview").jstree(true).move_node("a", "branch", "last"));
        assert.equal(moved, "a", "successful check preserves the move flow");
        assert.equal(moveRequests, before + 1, "one synthetic move POST");
        assert.equal(await page.locator(".alert-info").innerText(), "Synthetic move completed");
      });
    }
    await test("timeout restores browsing without claiming repair cancellation", async page => {
      let calls = 0;
      await page.route("**/informationobject/fullWidthTreeViewSync", () => { calls++; });
      await ready(page, base); await page.clock.install();
      await page.locator("#a_anchor").hover();
      await page.waitForFunction(() => $("#fullwidth-treeview").jstree(true).get_node("a").state.disabled);
      await page.clock.fastForward(30001);
      assert.equal(await state(page, "a"), false);
      assert.equal(await state(page, "locked"), true);
      assert.equal(await dragAllowed(page), false);
      assert.equal(await page.locator(".alert-warning").innerText(), messages.en);
      await page.clock.fastForward(180000); assert.equal(calls, 1);
    });
    await test("anonymous navigation does not synchronize", async page => {
      let calls = 0;
      await page.route("**/informationobject/fullWidthTreeViewSync", route => { calls++; return route.abort(); });
      await ready(page, base, "en", false); await page.locator("#a_anchor").hover();
      await delay(80); assert.equal(calls, 0); assert.equal(await state(page, "a"), false);
      await page.locator("#a_anchor").click();
      await page.waitForFunction(() => document.querySelector("#main-column h1").textContent === "Record a");
    });
    await test("page reload permits a deliberate retry", async page => {
      let calls = 0;
      await page.route("**/informationobject/fullWidthTreeViewSync", route => route.fulfill({ status: ++calls === 1 ? 429 : 200, contentType: "application/json", body: '{"checked":true}' }));
      await ready(page, base); await page.locator("#a_anchor").hover();
      await page.locator(".alert-warning").waitFor();
      await page.reload(); await page.waitForSelector("#a_anchor");
      await page.locator("#a_anchor").hover();
      await page.waitForFunction(() => {const t=$("#fullwidth-treeview").jstree(true);return t.get_node("a") && !t.get_node("a").state.disabled;});
      assert.equal(calls, 2); assert.equal(await dragAllowed(page), true);
    });
  } finally {
    if (context) await context.close();
    await new Promise(resolve => server.close(resolve));
    report.browserClosed = true;
    fs.rmSync(profile, { recursive: true, force: true });
    console.log(JSON.stringify(report, null, 2));
    if (report.tests.some(t => !t.passed) || report.pageErrors.length) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
