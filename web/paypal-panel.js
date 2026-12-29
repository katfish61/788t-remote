/* PayPal panel (System page). The ESP32 and Pi hotspots have no internet, so the
   link can't usually open there: show a QR code for another phone, and a copyable link.
   The QR code is a fixed drawing of URL below (made with segno, error level M):
   regenerate it if the address changes. */
(function () {
  const URL = "https://paypal.me/keithtunney";
  const QR = "M4 4.5h7m6 0h1m2 0h1m1 0h1m3 0h7m-29 1h1m5 0h1m1 0h1m1 0h3m1 0h2m2 0h3m1 0h1m5 0h1m-29 1h1m1 0h3m1 0h1m2 0h1m3 0h1m1 0h2m3 0h1m1 0h1m1 0h3m1 0h1m-29 1h1m1 0h3m1 0h1m1 0h1m1 0h2m1 0h1m1 0h1m1 0h1m1 0h1m2 0h1m1 0h3m1 0h1m-29 1h1m1 0h3m1 0h1m1 0h2m2 0h2m1 0h1m1 0h1m1 0h1m2 0h1m1 0h3m1 0h1m-29 1h1m5 0h1m2 0h1m4 0h2m1 0h1m2 0h1m1 0h1m5 0h1m-29 1h7m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h7m-21 1h3m1 0h2m2 0h1m2 0h2m-20 1h1m1 0h4m1 0h1m1 0h1m1 0h3m1 0h2m1 0h1m1 0h2m1 0h2m1 0h1m-28 1h1m3 0h2m1 0h1m4 0h1m6 0h1m3 0h3m1 0h1m-27 1h3m2 0h3m1 0h2m1 0h2m1 0h3m1 0h6m-26 1h1m2 0h1m1 0h1m1 0h1m1 0h1m1 0h1m2 0h7m3 0h2m2 0h1m-26 1h4m1 0h1m4 0h4m3 0h3m2 0h1m1 0h1m-27 1h3m1 0h1m1 0h4m2 0h2m2 0h2m3 0h1m1 0h1m1 0h1m1 0h1m-29 1h1m2 0h6m4 0h2m1 0h1m1 0h2m1 0h1m1 0h1m1 0h1m1 0h2m-29 1h1m1 0h1m6 0h4m2 0h1m4 0h1m1 0h1m1 0h5m-29 1h2m1 0h2m1 0h1m3 0h1m1 0h1m3 0h3m1 0h1m4 0h1m-26 1h3m4 0h1m1 0h1m1 0h1m1 0h1m2 0h6m2 0h1m1 0h1m-27 1h3m1 0h3m2 0h1m1 0h3m1 0h1m1 0h3m4 0h1m3 0h1m-29 1h3m1 0h1m3 0h4m2 0h1m4 0h1m1 0h2m3 0h2m-28 1h2m2 0h3m5 0h1m1 0h4m1 0h8m-19 1h2m1 0h5m2 0h3m3 0h3m-27 1h7m2 0h3m3 0h1m1 0h4m1 0h1m1 0h1m1 0h1m-27 1h1m5 0h1m1 0h2m5 0h1m1 0h4m3 0h2m1 0h2m-29 1h1m1 0h3m1 0h1m1 0h1m1 0h2m2 0h1m1 0h9m-25 1h1m1 0h3m1 0h1m1 0h2m2 0h1m3 0h3m4 0h1m2 0h2m-28 1h1m1 0h3m1 0h1m5 0h1m1 0h1m1 0h1m3 0h2m1 0h2m2 0h2m-29 1h1m5 0h1m1 0h4m1 0h3m2 0h2m1 0h2m1 0h3m1 0h1m-29 1h7m4 0h1m2 0h1m3 0h4m1 0h2";
  let panel = null, opener = null;

  function copyText(text) {  // execCommand: the hotspots are plain http, where navigator.clipboard isn't available
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;opacity:0";
    panel.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) {}
    ta.remove();
    return ok;
  }

  function close() {
    panel.classList.remove("show");
    if (opener) opener.focus({ preventScroll: true });
  }

  function build() {
    panel = document.createElement("div");
    panel.id = "ppPanel";
    panel.innerHTML = `<div class="ppBox" role="dialog" aria-modal="true" aria-labelledby="ppTitle">
      <div id="ppTitle">Contribute with PayPal</div>
      <svg class="ppQr" viewBox="0 0 37 37" role="img" aria-label="QR code for ${URL}" shape-rendering="crispEdges"><rect width="37" height="37" fill="#fff"/><path stroke="#000" d="${QR}"/></svg>
      <div class="ppUrl">${URL.replace("https://", "")}</div>
      <div class="ppNote">The 788T's Wi-Fi has no internet. Scan this with another phone, or copy the link for later.</div>
      <div class="ppBtns"><button type="button" data-pp="copy">Copy link</button><a href="${URL}" target="_blank" rel="noopener">Open PayPal</a><button type="button" data-pp="close">Close</button></div>
      <div class="ppMsg" role="status"></div></div>`;
    panel.addEventListener("click", (e) => {
      const act = e.target.dataset && e.target.dataset.pp;
      if (act === "close" || e.target === panel) return close();
      if (act === "copy") panel.querySelector(".ppMsg").textContent = copyText(URL)
        ? "Link copied. Paste it in your browser when you have internet."
        : "Couldn't copy. The address is shown above.";
    });
    panel.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    document.body.appendChild(panel);
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("#ppOpen");
    if (!b) return;
    opener = b;
    if (!panel) build();
    panel.querySelector(".ppMsg").textContent = "";
    panel.classList.add("show");
    panel.querySelector("[data-pp=close]").focus({ preventScroll: true });
  });
})();
