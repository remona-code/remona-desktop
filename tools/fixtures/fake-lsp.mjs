#!/usr/bin/env node
// E09 test fikstürü — sahte LSP sunucusu (stdio JSON-RPC).
// initialize → yetenekler; didOpen → publishDiagnostics; definition/references
// → sabit konumlar; shutdown/exit → kapanış. Ağ yok.
'use strict';

let buf = Buffer.alloc(0);

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  process.stdout.write('Content-Length: ' + body.length + '\r\n\r\n');
  process.stdout.write(body);
}

function loc(uri, line, character) {
  return {
    uri,
    range: {
      start: { line, character },
      end: { line, character: character + 4 },
    },
  };
}

process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const header = buf.subarray(0, end).toString('ascii');
    const m = /Content-Length:\s*(\d+)/i.exec(header);
    if (!m) { buf = buf.subarray(end + 4); continue; }
    const len = Number(m[1]);
    const start = end + 4;
    if (buf.length < start + len) return;
    const body = buf.subarray(start, start + len).toString('utf8');
    buf = buf.subarray(start + len);
    let msg;
    try { msg = JSON.parse(body); } catch { continue; }
    handle(msg);
  }
});

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0', id: msg.id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          referencesProvider: true,
        },
        serverInfo: { name: 'fake-lsp', version: '1.0.0' },
      },
    });
    return;
  }
  if (msg.method === 'initialized') return;
  if (msg.method === 'shutdown') { send({ jsonrpc: '2.0', id: msg.id, result: null }); return; }
  if (msg.method === 'exit') { process.exit(0); }
  if (msg.method === 'textDocument/didOpen') {
    const uri = String((msg.params && msg.params.textDocument && msg.params.textDocument.uri) || '');
    if (uri) {
      send({
        jsonrpc: '2.0',
        method: 'textDocument/publishDiagnostics',
        params: {
          uri,
          diagnostics: [{
            range: { start: { line: 0, character: 3 }, end: { line: 0, character: 9 } },
            severity: 1,
            code: 'FAKE1',
            source: 'fake',
            message: 'örnek tanılama',
          }],
        },
      });
    }
    return;
  }
  if (msg.method === 'textDocument/definition') {
    const uri = String((msg.params && msg.params.textDocument && msg.params.textDocument.uri) || '');
    send({ jsonrpc: '2.0', id: msg.id, result: [loc(uri, 2, 4)] });
    return;
  }
  if (msg.method === 'textDocument/references') {
    const uri = String((msg.params && msg.params.textDocument && msg.params.textDocument.uri) || '');
    send({ jsonrpc: '2.0', id: msg.id, result: [loc(uri, 2, 4), loc(uri, 5, 0)] });
    return;
  }
  if (msg.id != null) send({ jsonrpc: '2.0', id: msg.id, result: null });
}
