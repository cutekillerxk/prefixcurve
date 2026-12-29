// Mirror the profiler's isolation tuple, including the null/missing equivalence.
const isolation = ['model', 'namespace', 'cache_salt', 'lora_id'];

function select(row) {
  const replica = row.replica ?? 0;
  // Pooled and round-robin profiles can otherwise ignore an invalid recorded ID.
  if (typeof replica !== 'string' && !Number.isSafeInteger(replica)) {
    throw new Error('--compare requires a string or safe integer for the recorded replica');
  }
  return {
    ids: row.input_ids ?? row.prompt_token_ids,
    scope: isolation.map(key => row[key] ?? null),
    replica,
  };
}

// The caller supplies distinct 1-based request numbers and validated token rows.
// Pair order defines the hypothetical lookup, even if the candidate arrived first.
export function createComparison([referenceRequest, candidateRequest], blockSize) {
  let saved, result;

  function observe(requestNumber, row) {
    if ('hash_ids' in row) {
      throw new Error('--compare requires input_ids or prompt_token_ids. Token positions are unavailable with hash_ids.');
    }
    if (requestNumber !== referenceRequest && requestNumber !== candidateRequest) return;
    const current = select(row);
    if (!saved) {
      // Snapshot only the first selected request. The caller can reuse its buffer.
      saved = { ...current, ids: current.ids.slice() };
      return;
    }
    const [reference, candidate] = requestNumber === candidateRequest
      ? [saved, current] : [current, saved];
    saved = undefined;
    const referenceTokens = reference.ids.length, candidateTokens = candidate.ids.length;
    const limit = Math.min(referenceTokens, candidateTokens);
    let commonTokens = 0;
    while (commonTokens < limit && reference.ids[commonTokens] === candidate.ids[commonTokens]) {
      commonTokens++;
    }
    let difference = 'token';
    if (commonTokens === limit) {
      if (referenceTokens === candidateTokens) difference = 'identical';
      else difference = referenceTokens < candidateTokens ? 'reference_end' : 'candidate_end';
    }
    const changedIsolationFields = isolation.filter((_, i) => reference.scope[i] !== candidate.scope[i]);
    const sharedFullBlocks = Math.floor(commonTokens / blockSize);
    // The reference stores every full block. Only the candidate reserves a token for logits.
    const eligible = Math.floor((candidateTokens - 1) / blockSize);
    result = {
      referenceRequest, candidateRequest, referenceTokens, candidateTokens, commonTokens,
      firstDifferenceToken: difference === 'identical' ? null : commonTokens + 1,
      difference, sharedFullBlocks,
      potentialReuseBlocks: changedIsolationFields.length ? 0 : Math.min(sharedFullBlocks, eligible),
      changedIsolationFields, sameRecordedReplica: reference.replica === candidate.replica,
    };
  }

  function finish() {
    if (!result) throw new Error('--compare requires both selected requests to exist in the trace');
    return result;
  }

  return { observe, finish };
}
