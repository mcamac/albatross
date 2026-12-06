import { run } from "./language";

self.addEventListener("message", (event: MessageEvent<{ source: string; input: string; debug?: boolean }>) => {
  const { source, input, debug } = event.data;
  self.postMessage(run(source, input, debug));
});
