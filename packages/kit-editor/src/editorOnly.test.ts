import { describe, expect, it } from 'vitest'
import { refusedParam } from './editorOnly'

const editorOnly = { 'edit.undo#scope': 'edit.undo {} without it', 'edit.redo#scope': 'edit.redo {} without it', 'layer.set#owner': 'layer.set without it' }

describe('the parameters a kit keeps for a person', () => {
  it("lets through the agent's own undo scope, which Kition's tools put in every undo step", () => {
    for (const command of ['edit.undo', 'edit.redo']) {
      expect(refusedParam(editorOnly, [{ command, params: { scope: 'agent' } }])).toBeNull()
    }
  })

  it('refuses another scope, and any value of another parameter', () => {
    expect(refusedParam(editorOnly, [{ command: 'edit.undo', params: { scope: 'person' } }])).toMatchObject({ step: 0, param: 'scope' })
    expect(refusedParam(editorOnly, [{ command: 'edit.redo', params: { scope: 'all' } }])).toMatchObject({ param: 'scope' })
    expect(refusedParam(editorOnly, [{ command: 'layer.set', params: { owner: 'agent' } }])).toMatchObject({ param: 'owner' })
  })

  it('says there is nothing to use instead when the kit names no call', () => {
    const kept = { 'layer.set#owner': 'layer.set without it', 'layer.set#lock': 'nothing: a lock is the person\'s' }
    expect(refusedParam(kept, [{ command: 'layer.set', params: { owner: 'agent' } }])?.message).toBe("step 0: `owner` of `layer.set` is the editor's, not an agent's parameter: use layer.set without it. Nothing was run.")
    expect(refusedParam(kept, [{ command: 'layer.set', params: { lock: true } }])?.message).toBe("step 0: `lock` of `layer.set` is the editor's, not an agent's parameter. For an agent there is nothing: a lock is the person's. Nothing was run.")
  })
})
