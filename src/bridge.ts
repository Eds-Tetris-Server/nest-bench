// bridge.html: lets the beta site (beta.nest.spunwave.com) copy this site's data. The beta opens this page in a hidden
// frame and asks for it; the answer is a backup (backup.ts: the jobs with their files, library sheets, workholding, job
// types, the page's choices), sent only to the beta, or to a page on this machine (tests). Same site (spunwave.com),
// so the frame sees this site's own storage. It only reads.
import { backup } from "./store.ts";

const ALLOWED = (origin: string) => {
  try {
    const u = new URL(origin);
    return origin === "https://beta.nest.spunwave.com" || u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch { return false; }
};

window.addEventListener("message", async (e: MessageEvent) => {
  if (!ALLOWED(e.origin) || e.data?.type !== "nest-bench copy") return;
  try {
    const bytes = await backup();
    (e.source as Window).postMessage({ type: "nest-bench copy", bytes }, { targetOrigin: e.origin, transfer: [bytes.buffer] });
  } catch (err) {
    (e.source as Window).postMessage({ type: "nest-bench copy", error: (err as Error).message }, { targetOrigin: e.origin });
  }
});
// (ready: the frame's parent may ask now)
if (window.parent !== window) window.parent.postMessage({ type: "nest-bench bridge ready" }, "*");
