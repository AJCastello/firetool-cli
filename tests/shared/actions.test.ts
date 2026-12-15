import { describe, it, expect } from 'bun:test'
import { SERVICE_DESTRUCTIVE_ACTIONS, SERVICE_ACTIONS } from '../../src/shared/actions.ts'

describe('SERVICE_DESTRUCTIVE_ACTIONS', () => {
  it('is keyed by every service in SERVICE_ACTIONS', () => {
    expect(Object.keys(SERVICE_DESTRUCTIVE_ACTIONS).sort()).toEqual(
      Object.keys(SERVICE_ACTIONS).sort(),
    )
  })

  it('lists exactly the destructive auth actions', () => {
    expect([...SERVICE_DESTRUCTIVE_ACTIONS.auth]).toEqual(['delete-user', 'clear-users'])
  })

  it('lists exactly the destructive firestore actions', () => {
    expect([...SERVICE_DESTRUCTIVE_ACTIONS.firestore]).toEqual([
      'delete',
      'delete-collection',
      'clear',
      'seed',
      'import',
    ])
  })

  it('lists exactly the destructive rtdb actions', () => {
    expect([...SERVICE_DESTRUCTIVE_ACTIONS.rtdb]).toEqual(['delete', 'clear', 'seed', 'import'])
  })

  it('lists exactly the destructive storage actions', () => {
    expect([...SERVICE_DESTRUCTIVE_ACTIONS.storage]).toEqual(['remove', 'clear'])
  })

  it('declares no destructive actions for read-only services', () => {
    expect(SERVICE_DESTRUCTIVE_ACTIONS.functions).toEqual([])
    expect(SERVICE_DESTRUCTIVE_ACTIONS.pubsub).toEqual([])
    expect(SERVICE_DESTRUCTIVE_ACTIONS.rules).toEqual([])
  })

  it('only names actions each service actually accepts', () => {
    for (const [service, actions] of Object.entries(SERVICE_DESTRUCTIVE_ACTIONS)) {
      for (const action of actions) {
        expect(SERVICE_ACTIONS[service as keyof typeof SERVICE_ACTIONS]).toContain(action)
      }
    }
  })
})
