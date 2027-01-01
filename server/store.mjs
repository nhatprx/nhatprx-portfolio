/**
 * Where the portfolio content and the uploaded resumes are kept.
 *
 * With DATA_DIR they are files in that folder, as on a Kerness VPS, where /data survives new versions and is part of the
 * backups. Without it they are in S3, as on EC2. Both have the same functions, so index.mjs does not need to know.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { resumeContentDisposition } from './resume.mjs'

export const RESUME_PREFIX = 'resumes/'
export const UPLOAD_PATH = '/api/resume/upload'
export const FILE_PATH = '/api/resume/file/'

const UPLOAD_SECONDS = 300
// What safeResumeName makes, behind a time stamp. Nothing here can leave the folder.
const FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,200}$/
const TYPES = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

/** Writes next to the target and renames, so that a crash or the version that still runs never sees half a file. */
async function writeWhole(path, write) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.new`
  const file = await open(temporary, 'wx', 0o600)
  try {
    await write(file)
    await file.sync()
    await file.close()
    await rename(temporary, path)
  } catch (err) {
    await file.close().catch(() => {})
    await unlink(temporary).catch(() => {})
    throw err
  }
}

/**
 * @param {{dir: string, secret: Buffer|string, maxBytes: number, now?: () => number}} options
 */
export async function createFileStore({ dir, secret, maxBytes, now = Date.now }) {
  const resumes = join(dir, 'resumes')
  const contentFile = join(dir, 'content.json')
  await mkdir(resumes, { recursive: true, mode: 0o700 })

  const nameOf = (key) => {
    const name = String(key).startsWith(RESUME_PREFIX) ? key.slice(RESUME_PREFIX.length) : ''
    if (!FILE_NAME.test(name) || !TYPES[extname(name).toLowerCase()]) throw new Error('invalid key')
    return name
  }
  const sign = (name, type, expires) =>
    createHmac('sha256', secret).update(`upload\n${name}\n${type}\n${expires}`).digest('hex')

  return {
    async readContent() {
      try {
        return await readFile(contentFile, 'utf8')
      } catch (err) {
        if (err.code === 'ENOENT') return null
        throw err
      }
    },

    writeContent: (body) => writeWhole(contentFile, (file) => file.writeFile(body)),

    /** A link that lets the browser send exactly this file, once it has signed in, for some minutes. */
    async presign(key, { contentType }) {
      const name = nameOf(key)
      const expires = Math.floor(now() / 1000) + UPLOAD_SECONDS
      const query = new URLSearchParams({ name, expires, signature: sign(name, contentType, expires) })
      return `${UPLOAD_PATH}?${query}`
    },

    publicUrl: (key) => FILE_PATH + nameOf(key),

    async remove(key) {
      await unlink(join(resumes, nameOf(key))).catch((err) => {
        if (err.code !== 'ENOENT') throw err
      })
    },

    /** Takes the file of an upload link. Returns the status and the answer. */
    async receive(req, query) {
      const name = query.get('name') || ''
      const expires = Number(query.get('expires'))
      const type = String(req.headers['content-type'] || '')
      const given = Buffer.from(query.get('signature') || '', 'hex')
      const wanted = Buffer.from(sign(name, type, expires), 'hex')
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return [403, { error: 'invalid upload link' }]
      if (!(expires >= now() / 1000)) return [403, { error: 'this upload link has expired' }]
      nameOf(RESUME_PREFIX + name)
      if (Number(req.headers['content-length']) > maxBytes) return [413, { error: 'file too large' }]
      let total = 0
      try {
        await writeWhole(join(resumes, name), async (file) => {
          for await (const chunk of req) {
            total += chunk.length
            if (total > maxBytes) throw Object.assign(new Error('file too large'), { status: 413 })
            await file.write(chunk)
          }
          if (!total) throw Object.assign(new Error('the file is empty'), { status: 400 })
        })
      } catch (err) {
        if (err.status) return [err.status, { error: err.message }]
        throw err
      }
      return [200, { ok: true }]
    },

    /** Sends a resume as a download. Returns false when there is none with this name. */
    async send(res, name) {
      let path, info
      try {
        path = join(resumes, nameOf(RESUME_PREFIX + name))
        info = await stat(path)
      } catch {
        return false
      }
      res.writeHead(200, {
        'Content-Type': TYPES[extname(name).toLowerCase()],
        'Content-Length': info.size,
        // Without this a PDF would open as a page of this site.
        'Content-Disposition': resumeContentDisposition(name.replace(/^\d{8}T\d{6}-/, '')),
        'X-Content-Type-Options': 'nosniff',
        // Cloudflare would otherwise go on giving out a resume that was deleted.
        'Cache-Control': 'private, no-cache',
      })
      createReadStream(path).on('error', () => res.destroy()).pipe(res)
      return true
    },
  }
}

/**
 * Fills an empty folder with the content of the site from before, once. When that does not work, the site shows its
 * defaults, and the next start tries again.
 */
export async function seedContent(store, url, maxBytes) {
  if (!url || (await store.readContent()) !== null) return false
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`status ${res.status}`)
    const body = await res.text()
    const content = JSON.parse(body)
    if (!content || typeof content !== 'object' || Buffer.byteLength(body) > maxBytes) throw new Error('not the content of a portfolio')
    await store.writeContent(JSON.stringify(content))
    console.log('[api] took over the content from before')
    return true
  } catch (err) {
    console.error('[api] could not take over the content from before:', err.message)
    return false
  }
}

/** The same in S3. The SDK is only loaded here. */
export async function createS3Store({ region, bucket, contentKey, maxBytes }) {
  const { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } = await import('@aws-sdk/client-s3')
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const s3 = new S3Client({ region })
  return {
    async readContent() {
      try {
        const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: contentKey }))
        return await out.Body.transformToString()
      } catch (err) {
        // S3 masks a missing key as AccessDenied unless the caller may ListBucket.
        const code = err?.name || err?.Code || err?.$metadata?.httpStatusCode
        if (code === 'NoSuchKey' || code === 404) return null
        throw err
      }
    },
    writeContent: (body) =>
      s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: contentKey,
          Body: body,
          ContentType: 'application/json',
          CacheControl: 'no-store',
        })
      ),
    // ContentLengthRange makes S3 enforce the size limit itself: the size the client declared is untrusted, so the range is
    // what actually stops an oversized upload.
    presign: (key, { contentType, contentDisposition }) =>
      getSignedUrl(
        s3,
        new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType, ContentDisposition: contentDisposition }),
        { expiresIn: UPLOAD_SECONDS, ContentLengthRange: [1, maxBytes] }
      ),
    publicUrl: (key) => `https://${bucket}.s3.${region}.amazonaws.com/${encodeURI(key)}`,
    remove: (key) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })),
  }
}
