export function expand({ runs, ...summary }) {
  const curve = [];
  let rank = 0, reused = 0;
  for (let i = 0; i < runs.length; i += 3) {
    for (let k = 0; k < runs[i + 2]; k++) {
      rank += runs[i];
      reused += runs[i + 1] * summary.blockSize;
      curve.push([rank, reused]);
    }
  }
  return { ...summary, curve };
}
