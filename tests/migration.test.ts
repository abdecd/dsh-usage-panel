import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createSession, attempt, TestData } from './session-fixture.ts'
import { type Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { usagePanelProjectionDefinition } from '../src/host/projection-unit.ts'
import { listPersistenceRevisions } from '../src/host/index.ts'
import { scanFallback } from '../src/host/scan.ts'
import { usageLedgerKey } from '../src/host/history.ts'

function bill(session: Session, input: number, step: number) {
  session.append('assistant/attempt', attempt(input, step))
  session.append('step/end', { turn: 1, step } as never)
}

function fork(service?: TestData) {
  const parent = createSession(SessionId('usage-parent'))
  bill(parent, 100, 1)
  const child = createSession(SessionId('usage-child'), parent.snapshotEvents(), {
    ...parent.header, id: SessionId('usage-child'), isSeeded: true, parentSession: parent.id,
  }, SessionLogOffset(parent.seq), service)
  bill(child, 7, 2)
  return child
}

test('0.3.0-rc.1 target peer dependencies and cohort consistency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const peerDeps = pkg.peerDependencies || {}
  const devDeps = pkg.devDependencies || {}

  // All @deepseek-ai/dsh-* peer dependencies must use exact ^0.3.0-rc.1 range
  for (const [name, range] of Object.entries(peerDeps)) {
    if (name.startsWith('@deepseek-ai/dsh-')) {
      assert.equal(range, '^0.3.0-rc.1', `peerDependency ${name} should have exact '^0.3.0-rc.1' range, got ${range}`)
    }
  }

  // All @deepseek-ai/dsh-* devDependencies must be 0.3.0-rc.1 exact cohort
  for (const [name, ver] of Object.entries(devDeps)) {
    if (name.startsWith('@deepseek-ai/dsh-')) {
      assert.equal(ver, '0.3.0-rc.1', `devDependency ${name} should be exact '0.3.0-rc.1', got ${ver}`)
    }
  }

  assert.equal(pkg.version, '0.2.0', 'Plugin self version should remain 0.2.0 (no selfbump)')
})

test('rc.2 persistence list() revisions keep unchanged sessions on the ledger cache', async () => {
  const live = fork()
  let listCalls = 0
  const errors: string[] = []
  const revisions = await listPersistenceRevisions({
    list: async () => {
      listCalls += 1
      return [{ header: live.header, revision: 'file:1' }]
    },
  }, (message) => errors.push(message))
  assert.equal(listCalls, 1)
  assert.equal(revisions.get(usageLedgerKey(live.header)), 'file:1')
  assert.deepEqual(errors, [])
})

test('rc.1 live and restored snapshots exclude inherited usage and reread after appends', async () => {
  const live = fork()
  assert.equal('events' in live, false)
  const snapshot = live.snapshotEvents()
  const sq = {
    listSessions: async () => [{ header: live.header, live: true, persisted: true }],
    readSession: async () => ({ session: live.header, inheritedEventCount: live.inheritedEventCount, events: live.snapshotEvents() }),
  }
  const deps = { sq: sq as never, providerNames: {}, logFailure: (message: string) => assert.fail(message), liveSessionOf: () => live }
  assert.equal((await scanFallback(deps, Date.now())).allTime.totals.input, 7)
  bill(live, 3, 3)
  assert.notEqual(live.snapshotEvents(), snapshot)
  assert.equal((await scanFallback(deps, Date.now())).allTime.totals.input, 10)
  sq.listSessions = async () => [{ header: live.header, live: false, persisted: true }]
  assert.equal((await scanFallback(deps, Date.now())).allTime.totals.input, 10)
  const restored = createSession(live.id, live.snapshotEvents(), live.header, live.inheritedEventCount, undefined, 'restore')
  assert.equal(restored.inheritedEventCount, live.inheritedEventCount)
  assert.ok(restored.firstLiveSeq > restored.inheritedEventCount)
})

test('rc.1 real projection registry accepts state/wire definition and removes it on fiber disposal', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(TestData)
    await ctx.plugin(SessionProjectionRegistry)
    const fiber = await ctx.plugin(Object.assign(async (child: Context) => {
      await child.sessionProjections.register(usagePanelProjectionDefinition)
    }, { inject: ['sessionProjections'] }))
    const live = fork(ctx.sessionData)
    assert.equal(ctx.sessionProjections.getProjections(live.readonlyView(), ['usagePanel']).values.usagePanel?.totals.input, 7)
    assert.equal(ctx.sessionProjections.getProjections(live).values.usagePanel?.totals.input, 7)
    await fiber.dispose()
    assert.equal(ctx.sessionProjections.getProjections(live).values.usagePanel, undefined)
  } finally {
    await ctx.fiber.dispose()
  }
})
