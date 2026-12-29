import { profile } from './lib/profile.mjs';

self.onmessage = ({ data: { bytes, text, blockSize } }) => {
  try {
    const trace = bytes ? new TextDecoder().decode(bytes) : text;
    for (const route of ['recorded', 'pooled', 4]) {
      const result = profile(trace, { blockSize, route, maxBlocks: 400_000, maxRequests: 250_000 });
      self.postMessage({ route, result });
    }
    self.postMessage({ done: true });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
