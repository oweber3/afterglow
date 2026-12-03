// Highlights the download that matches the visitor's system. The page works without it.
(function () {
  function detectOs() {
    var p = ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || "").toLowerCase();
    if (p.indexOf("win") !== -1) return "windows";
    if (p.indexOf("mac") !== -1) return "mac";
    return null;
  }

  var os = detectOs();
  var note = document.getElementById("os-note");
  if (!os || !note) return;

  var card = document.querySelector('.dl[data-os="' + os + '"]');
  if (!card) return;
  card.classList.add("match");
  card.parentNode.insertBefore(card, card.parentNode.firstChild);
  note.textContent = os === "windows"
    ? "Looks like you're on Windows."
    : "Looks like you're on a Mac. The Mac version is coming soon.";
})();
