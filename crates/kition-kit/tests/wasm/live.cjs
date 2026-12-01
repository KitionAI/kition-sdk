const assert = require('node:assert/strict')

exports.editAcrossReplicas = function (writer, reader, note) {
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
}

exports.readThroughPort = function (doc) {
  doc.startLive(4n)
  assert.deepEqual(JSON.parse(doc.touchedObjects([])), [])
  doc.execute('projection.rename', JSON.stringify({ text: 'Changed' }))
  const changes = doc.exportLive()
  assert.ok(changes.length > 0)
  doc.acceptLive(5n, changes)
  assert.equal(doc.exportLive().length, 0)
}
