/** Router shards: Thread affinity, stable ids, and the spread a sample produces. */
import { describe, expect, it } from 'vitest'
import { shardLoads, shardOf, shardSessionIds, stableHash, triggerSessionId } from '../src/app/shards.ts'

describe('router shards', () => {
  it('keeps the base Router id and suffixes the extra shards', () => {
    expect(shardSessionIds('master', 1)).toEqual(['master'])
    expect(shardSessionIds('master', 3)).toEqual(['master', 'master-shard-1', 'master-shard-2'])
    // A broken setting still yields at least one Router rather than none.
    expect(shardSessionIds('master', 0)).toEqual(['master'])
  })
  it('places one Thread on one shard for every message, and everything on the base Router while sharding is off', () => {
    const ids = new Set<string>()
    for (let attempt = 0; attempt < 100; attempt += 1) ids.add(triggerSessionId({ thread: 'github:12' }, 'master', 4))
    expect(ids.size).toBe(1)
    expect(triggerSessionId({ thread: 'github:12' }, 'master', 1)).toBe('master')
    expect(triggerSessionId({}, 'master', 4)).toBe('master')
  })
  it('hashes deterministically, and spreads distinct threads over every shard', () => {
    expect(stableHash('github:12')).toBe(stableHash('github:12'))
    expect(stableHash('github:12')).not.toBe(stableHash('github:13'))
    const loads = shardLoads(Array.from({ length: 400 }, (_, index) => `github:${index}`), 4)
    expect(loads).toHaveLength(4)
    expect(loads.reduce((sum, load) => sum + load, 0)).toBe(400)
    expect(loads.every(load => load > 60)).toBe(true)
  })
  it('maps a shard index into the shard set by plain modulo', () => {
    expect(shardOf('github:12', 4)).toBe(stableHash('github:12') % 4)
    expect(shardOf('github:12', 1)).toBe(0)
  })
})
