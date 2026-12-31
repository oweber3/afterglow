import { test } from "node:test";
import assert from "node:assert/strict";
import { localPage, origin } from "./browser/local.mjs";

function luminance(rgb) {
  return rgb.slice(0, 3).reduce((sum, byte, i) => {
    const c = byte / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}

// Measure the rendered layers. A solid square of the actual text color avoids
// sampling the edge of antialiased glyphs or depending on which font is installed.
for (const look of ["quickpanel", "glass", "cascade"]) {
  test(`${look} text contrasts with the brightest allowed cover`, async t => {
    const page = await localPage(t, { width: 640, height: 480 });
    if (!page) return;
    await page.goto(origin);
    await page.addStyleTag({ url: "/web/shared/tokens.css" });
    if (look === "quickpanel") {
      await page.evaluate(async () => {
        const { mountQuickPanel } = await import("/web/shared/quickpanel.js");
        mountQuickPanel({ on: () => () => {} });
      });
    } else await page.addStyleTag({ url: `/web/views/${look}/${look}.css` });
    await page.evaluate(look => {
      // The cover's minimum shared scrim is 35%. Menus can also sit over white type.
      document.body.style.cssText = "height:100vh;margin:0";
      document.body.style.background = look === "quickpanel" ? "white" : "rgb(166,166,166)";
      document.documentElement.classList.add("ag-bd");
      document.body.innerHTML = '<div class="ag-bd-cover"></div>' + ({
        quickpanel: '<div class="ag-qp open reduced"><div class="ag-qp-heading"></div></div>',
        glass: '<div id="glass"><div class="card glass"><div class="line now"><span class="w lit"></span></div></div></div>',
        cascade: '<div id="stage"><div class="tok-lit"></div></div>',
      })[look];
      document.documentElement.style.setProperty("--hl", "#898989");
      document.documentElement.style.setProperty("--accent", "#131313");
      const sample = document.querySelector(".ag-qp-heading,.w,.tok-lit");
      const box = sample.closest(".ag-qp,.card,#stage");
      box.style.cssText = "position:fixed;inset:0;width:640px;height:480px;margin:0;max-height:none";
      sample.style.cssText = "display:block;position:absolute;left:300px;top:20px;width:40px;height:40px;margin:0;opacity:1;background-clip:border-box";
      if (look !== "cascade") sample.style.backgroundColor = "currentColor";
    }, look);
    const png = (await page.screenshot()).toString("base64");
    const [ink, surface] = await page.evaluate(async png => {
      const img = new Image();
      img.src = "data:image/png;base64," + png;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return [320, 348].map(x => [...ctx.getImageData(x, 40, 1, 1).data]);
    }, png);
    const ratio = (luminance(ink) + 0.05) / (luminance(surface) + 0.05);
    t.diagnostic(look + " contrast of " + ratio.toFixed(2));
    assert.ok(ratio >= (look === "quickpanel" ? 4.5 : 3), `${ink} over ${surface} = ${ratio.toFixed(2)}:1`);
  });
}
