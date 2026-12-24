const assert = require('node:assert/strict')

exports.editAcrossKdmStates = function (writer, reader, note) {
  writer.startLive(4n)
  reader.startLive(4n)
  writer.modelBatch(JSON.stringify({
    origin: { kind: 'person', principal: 'writer' },
    ops: [{ op: 'text.insert', target: note, field: 'body', index: 0, text: 'typed' }],
  }))
  const changes = writer.exportLive()
  assert.ok(changes instanceof Uint8Array && changes.length > 0)
  assert.deepEqual(JSON.parse(reader.touchedObjects([changes])), [[note]])
  assert.deepEqual(JSON.parse(reader.inspect()).notes, [''])
  assert.deepEqual(JSON.parse(reader.receiveLive(5n, changes)), { kind: 'full' })
  assert.deepEqual(JSON.parse(reader.inspect()).notes, ['typed'])
  writer.acceptLive(5n, changes)
  assert.equal(writer.exportLive().length, 0)
  assert.deepEqual(reader.snapshot(), writer.snapshot())
  assert.deepEqual(writer.exportLiveBatch(), { changes: new Uint8Array() })
  writer.modelBatch(JSON.stringify({
    origin: { kind: 'person', principal: 'writer' },
    ops: [{ op: 'create', type: 'Note', in: 'root.rows' }],
  }))
  const batch = writer.exportLiveBatch()
  assert.deepEqual(batch.changes, writer.exportLive())
  const scope = JSON.parse(writer.modelDescribe()).rootId
  assert.deepEqual(batch.axisMoves, [{ scope, axis: 'rows', kind: 'insert', at: 0, count: 1 }])
  const b2 = { scope, rows: [1, 2], cols: [1, 2] }
  reader.restoreEditorState(JSON.stringify({ held: b2, editRange: b2, text: 'pending', caret: 3 }))
  reader.receiveLive(6n, batch.changes)
  reader.remoteAxisMoves(JSON.stringify(batch.axisMoves))
  const b3 = { ...b2, rows: [2, 3] }
  assert.deepEqual(JSON.parse(reader.editorState()), { held: b3, editRange: b3, text: 'pending', caret: 3 })
}

exports.readThroughPort = function (doc) {
  doc.startLive(4n)
  assert.deepEqual(JSON.parse(doc.touchedObjects([])), [])
  doc.execute('projection.rename', JSON.stringify({ text: 'Changed' }))
  const changes = doc.exportLive()
  assert.ok(changes.length > 0)
  assert.deepEqual(doc.exportLiveBatch(), { changes })
  doc.acceptLive(5n, changes)
  assert.equal(doc.exportLive().length, 0)
}

exports.pageTime = () => Date.now()

/** Runs `read` in a page whose time zone is `offset` minutes west of UTC, as getTimezoneOffset answers it. */
exports.withOffset = function (offset, read) {
  const own = Date.prototype.getTimezoneOffset
  Date.prototype.getTimezoneOffset = () => offset
  try {
    read()
  } finally {
    Date.prototype.getTimezoneOffset = own
  }
}
