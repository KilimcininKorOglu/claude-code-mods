import { describe, expect, test, tier } from 'claude-code/testing'

import { isCut } from '../hooks/link'

tier('user')

// Each text is an engine error measured on Claude Code 2.1.340 in a live session, with the plugin
// name the engine puts in front of it.
const SOCKET = '/Users/someone/.claude/sage-memory/daemon.sock'

describe('a call cut with its dispatch is not a failure of the daemon', () => {
  test('a process run cut by an Escape is a cut', () => {
    expect(isCut('sage-memory: $.process.run(node) aborted')).toBe(true)
  })

  test('a daemon request cut by an Escape is a cut', () => {
    expect(isCut(`sage-memory: $.http.fetch(http://sage-memory/remind/tool) over ${SOCKET} failed: The operation was aborted.`)).toBe(true)
  })

  // Measured on 2.1.341: a request a hook starts after the Escape already cut its dispatch fails with
  // the cut's reason, not with the in-flight text above.
  test('a daemon request started in a dispatch an Escape already cut is a cut', () => {
    expect(isCut(`sage-memory: $.http.fetch(http://sage-memory/remind/trigger) over ${SOCKET} failed: user-cancel`)).toBe(true)
  })
})

describe('a call that failed on its own is still a failure', () => {
  test('a process run past its engine limit is not a cut', () => {
    expect(isCut('sage-memory: $.process.run(node) aborted: still running after 40000ms')).toBe(false)
  })

  test('a daemon request past its engine limit is not a cut', () => {
    expect(isCut(`sage-memory: $.http.fetch(http://sage-memory/remind/tool) over ${SOCKET} aborted: no complete answer within 35000ms`)).toBe(false)
  })

  test('a daemon whose socket is gone is not a cut', () => {
    expect(isCut(`sage-memory: $.http.fetch(http://sage-memory/status) over ${SOCKET} failed: ENOENT: ENOENT: Was there a typo in the url or port?`)).toBe(false)
  })

  test('a call past the mod own limit is not a cut', () => {
    expect(isCut('/remind/tool gave no answer in 30 s')).toBe(false)
  })

  test('a call the test engine could not answer is not a cut', () => {
    expect(isCut('no implementation for http.fetch')).toBe(false)
  })

  test('a launcher that failed is not a cut', () => {
    expect(isCut('the daemon did not start: EADDRINUSE')).toBe(false)
  })
})
