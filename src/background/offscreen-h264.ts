import { buildH264 } from "../services/remux/h264";
import type { H264Request } from "../types/messages";

chrome.runtime.onMessage.addListener((message: H264Request, sender, reply) => {
  if (message?.type !== "BUILD_H264" || sender.id !== chrome.runtime.id || sender.tab) return false;
  buildH264(message.rendition).then(
    (file) => reply({ ok: true, data: URL.createObjectURL(file) }),
    (error: unknown) => reply({ ok: false, error: String(error) }),
  );
  return true;
});
