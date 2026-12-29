import { profile } from './lib/profile.mjs';

self.onmessage = async ({ data: { file, text, blockSize } }) => {
  try {
    const trace = file ? await file.text() : text;
    for (const route of ['recorded', 'pooled', 4]) {
      const result = profile(trace, { blockSize, route, maxBlocks: 400_000, maxRequests: 250_000 });
      self.postMessage({ route, result });
    }
    self.postMessage({ done: true });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
