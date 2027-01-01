import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFileStore, seedContent, FILE_PATH } from '../store.mjs'

const TYPE = 'application/pdf'

async function open(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'store-'))
  let time = 1_700_000_000_000
  const store = await createFileStore({ dir, secret: 'secret', maxBytes: 1000, now: () => time, ...options })
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    try {
      if (req.method === 'PUT') {
        const [status, body] = await store.receive(req, url.searchParams)
        return res.writeHead(status).end(JSON.stringify(body))
      }
      if (!(await store.send(res, url.pathname.slice(FILE_PATH.length)))) res.writeHead(404).end()
    } catch {
      res.writeHead(500).end()
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const put = (link, body, type = TYPE) => fetch(base + link, { method: 'PUT', body, headers: { 'Content-Type': type } })
  return { store, dir, base, put, later: (ms) => (time += ms) }
}

test('content is kept, and there is none at first', async (t) => {
  const { store } = await open(t)
  assert.equal(await store.readContent(), null)
  await store.writeContent('{"en":1}')
  await store.writeContent('{"en":2}')
  assert.equal(await store.readContent(), '{"en":2}')
})

test('a resume goes up with its link, comes back as a download, and is deleted', async (t) => {
  const { store, base, put } = await open(t)
  const key = 'resumes/20270101T120000-My-CV.pdf'
  assert.equal((await put(await store.presign(key, { contentType: TYPE }), 'the file')).status, 200)
  const res = await fetch(base + store.publicUrl(key))
  assert.equal(await res.text(), 'the file')
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="My-CV.pdf"')
  assert.equal(res.headers.get('content-type'), TYPE)
  assert.equal(res.headers.get('cache-control'), 'private, no-cache')
  await store.remove(key)
  await store.remove(key)
  assert.equal((await fetch(base + store.publicUrl(key))).status, 404)
})

test('an upload link is for one file, one type and some minutes', async (t) => {
  const { store, dir, put, later } = await open(t)
  const link = await store.presign('resumes/a.pdf', { contentType: TYPE })
  assert.equal((await put(link.replace('a.pdf', 'b.pdf'), 'x')).status, 403)
  assert.equal((await put(link, 'x', 'text/html')).status, 403)
  assert.equal((await put(link.replace(/signature=.*/, 'signature='), 'x')).status, 403)
  assert.equal((await put(link.replace(/expires=\d+/, 'expires=9999999999'), 'x')).status, 403)
  assert.equal((await put(link, 'x'.repeat(1001))).status, 413)
  assert.equal((await put(link, '')).status, 400)
  later(301_000)
  assert.equal((await put(link, 'x')).status, 403)
  assert.deepEqual(await readdir(join(dir, 'resumes')), [])
})

test('no name leads out of the folder', async (t) => {
  const { store, base } = await open(t)
  for (const name of ['../content.json', '..%2Fcontent.json', 'a/../../x.pdf', '.hidden.pdf', 'page.html', '', 'a\\b.pdf']) {
    await assert.rejects(async () => store.presign(`resumes/${name}`, { contentType: TYPE }), /invalid key/, name)
    await assert.rejects(async () => store.remove(`resumes/${name}`), /invalid key/, name)
  }
  await store.writeContent('{}')
  assert.equal((await fetch(`${base}${FILE_PATH}..%2Fcontent.json`)).status, 404)
})

test('the content from before is taken over once', async (t) => {
  const { store } = await open(t)
  let body = 'no JSON'
  const old = createServer((_, res) => res.end(body))
  await new Promise((done) => old.listen(0, '127.0.0.1', done))
  t.after(() => old.close())
  const url = `http://127.0.0.1:${old.address().port}/`
  assert.equal(await seedContent(store, url, 1000), false)
  assert.equal(await store.readContent(), null)
  body = '{"en":{}}'
  assert.equal(await seedContent(store, url, 1000), true)
  await store.writeContent('{"en":"mine"}')
  assert.equal(await seedContent(store, url, 1000), false)
  assert.equal(await store.readContent(), '{"en":"mine"}')
})
