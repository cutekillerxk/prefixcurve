import { profile } from './lib/profile.mjs';

self.onmessage = async ({ data: { file, text, blockSize } }) => {
  try {
    const trace = file ? await file.text() : text;
    const profiles = {};
    for (const route of ['recorded', 'pooled', 4]) {
      profiles[route] = profile(trace, { blockSize, route, maxBlocks: 400_000 });
      self.postMessage({ route, result: profiles[route] });
    }
    self.postMessage({ done: true });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
