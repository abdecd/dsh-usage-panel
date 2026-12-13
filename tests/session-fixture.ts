import { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, type SessionHeader, type SessionEvent, type SessionId, type SessionLogOffset } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

export class TestData extends SessionDataService {
  async createData(): Promise<never> { throw new Error('unexpected create') }
  async open(): Promise<never> { throw new Error('unexpected open') }
}

export function createSession(id: SessionId, seed?: readonly SessionEvent[], header?: SessionHeader,
  cut?: SessionLogOffset, service = new TestData(new Context()), mode: 'create' | 'restore' = 'create') {
  const data = new ArraySessionData(checkSessionLog(id, header, seed, cut, 'snapshot'), service)
  return Session.fromData(data, { mode })
}

export function attempt(input: number, step = 1) {
  return { turn: 1, step, stream: [{ type: 'chunk' as const, time: Date.now(),
    chunk: { type: 'usage' as const, usage: { inputTokens: input, outputTokens: 0 } } }] }
}
