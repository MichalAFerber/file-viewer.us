// What the analytics server receives. Opens every page under its real name, with its real
// headers and a copy of Plausible's real script (https://plausible.tgwab.us/js/script.manual.js
// as of December 27, 2026), and answers every request here, so nothing leaves this machine.
// Each page is opened from a private address, with private words in its own address; then a
// file is opened, and every link is clicked. None of that may reach Plausible.
//
// The viewers share another version of this test, because they each show a file.
import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const SITE = "https://file-viewer.us", ANALYTICS = "https://plausible.tgwab.us";
const SCRIPT = readFileSync(new URL("fixtures/plausible-script.manual.min.js", import.meta.url));
const PRIVATE = /roe|severance|inbox/i;

export async function checkPageView({ browser, check, root, port }) {
  const ctx = await browser.newContext();
  let events = [];
  const sent = [], refused = [];
  // Plausible's script stays quiet in a driven browser unless this is set.
  await ctx.addInitScript(() => { window.__plausible = true; });
  await ctx.route("**/*", async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === SITE) {
      const res = await fetch(`http://localhost:${port}${url.pathname}`);
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    }
    if (url.origin === ANALYTICS) {
      sent.push(req.url(), JSON.stringify(await req.allHeaders()), req.postData() || "");
      if (url.pathname === "/api/event") {
        events.push(JSON.parse(req.postData()));
        return route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*" }, body: "ok" });
      }
      if (url.pathname === "/js/script.manual.js") return route.fulfill({ contentType: "application/javascript", body: SCRIPT });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) refused.push(m.text()); });

  const pages = readdirSync(root).filter((f) => f.endsWith(".html"));
  await check("page view: every page is tested", () => pages.length >= 9);
  for (const file of pages) {
    const path = file === "404.html" ? "/no/such/page" : file === "index.html" ? "/" : "/" + file.replace(".html", "");
    events = [];
    await page.goto(`${SITE}${path}?q=jane-roe#roe`, { waitUntil: "load", referer: "https://mail.example/inbox?from=roe" });
    if (await page.locator("#fileInput").count()) {
      await page.setInputFiles("#fileInput", { name: "Jane Roe severance.pdf", mimeType: "", buffer: Buffer.from("%PDF-1.4") });
      await check(`page view: ${path} opens the sample file`, async () => /Jane Roe/.test(await page.locator("#routeMsg").textContent()));
    }
    await page.evaluate(() => {
      // runs after every other listener, so the page stays here and trackers still see the click
      for (const type of ["click", "auxclick"]) window.addEventListener(type, (e) => e.preventDefault());
      for (const a of document.querySelectorAll("a[href]")) {
        for (const [type, how] of [["click", {}], ["auxclick", { button: 1 }]]) a.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...how }));
      }
      // Hiding the page makes Plausible send how long and how far the visitor read. It is the
      // last thing sent, so anything a click sent is in the list before it.
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    for (let i = 0; i < 50 && events.length < 2; i++) await page.waitForTimeout(100);
    const got = events.map((e) => [e.n, e.u, e.r]);
    await check(`page view: ${path} sends its own address, the other site's name, and no click`, () => {
      const want = [["pageview", SITE + path, "https://mail.example"], ["engagement", SITE + path, undefined]];
      if (!isDeepStrictEqual(got, want)) throw new Error(JSON.stringify(got));
      return true;
    });
  }
  await check("page view: nothing private in any request to the analytics server",
    () => sent.length > 0 && !sent.some((s) => PRIVATE.test(decodeURIComponent(s))));
  await check("page view: nothing refused", () => { if (refused.length) throw new Error(refused[0]); return true; });
  await ctx.close();
}
