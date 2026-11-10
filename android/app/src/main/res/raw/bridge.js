// Runs at the start of every page from the app's origin, beside the
// `studioAndroid` channel MainActivity adds.
(() => {
  const app = globalThis.studioAndroid;
  if (!app) return;
  const send = (message) => app.postMessage(JSON.stringify(message));

  // web-rust saves a tape by clicking a detached `<a download>` to a blob
  // URL, which a WebView can't download, so the file's bytes go to the app.
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download || !this.href.startsWith("blob:")) return click.call(this);
    const name = this.download;
    fetch(this.href)
      .then((response) => response.blob())
      .then((blob) => {
        const reader = new FileReader();
        reader.onload = () =>
          send({ type: "save", name, mime: blob.type, data: reader.result.split(",")[1] });
        reader.readAsDataURL(blob);
      });
  };

  // The Device's light/dark switch sets `dark` on <html>; the status and
  // navigation bars follow it.
  // At the document's start there's no <html> yet.
  document.addEventListener("DOMContentLoaded", () => {
    const root = document.documentElement;
    const theme = () => send({ type: "theme", dark: root.classList.contains("dark") });
    new MutationObserver(theme).observe(root, { attributes: true, attributeFilter: ["class"] });
    theme();
  });
})();
