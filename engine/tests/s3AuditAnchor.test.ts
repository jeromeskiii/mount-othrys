import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditTrail } from '../src/storage/AuditTrail'
import {
  S3AuditAnchor,
  S3_AUDIT_BUCKET_ENV,
  S3_AUDIT_RETENTION_DAYS_ENV,
} from '../src/storage/S3AuditAnchor'

function memoryS3(): { client: S3Client; objects: Map<string, string>; puts: PutObjectCommand['input'][] } {
  const objects = new Map<string, string>()
  const puts: PutObjectCommand['input'][] = []
  const client = {
    async send(command: PutObjectCommand | GetObjectCommand | ListObjectsV2Command): Promise<unknown> {
      if (command instanceof PutObjectCommand) {
        const input = command.input
        const key = `${input.Bucket}/${input.Key}`
        puts.push(input)
        if (objects.has(key)) {
          const error = new Error('already exists') as Error & { $metadata: { httpStatusCode: number } }
          error.name = 'PreconditionFailed'
          error.$metadata = { httpStatusCode: 412 }
          throw error
        }
        objects.set(key, String(input.Body))
        return {}
      }
      if (command instanceof GetObjectCommand) {
        const input = command.input
        const key = `${input.Bucket}/${input.Key}`
        const body = objects.get(key)
        if (body === undefined) throw new Error(`missing key: ${key}`)
        return { Body: { transformToString: async () => body } }
      }
      const input = command.input
      const bucket = String(input.Bucket)
      const prefix = `${bucket}/${input.Prefix}`
      return {
        Contents: [...objects.keys()]
          .filter(objectKey => objectKey.startsWith(prefix))
          .map(objectKey => ({ Key: objectKey.slice(bucket.length + 1) })),
        IsTruncated: false,
      }
    },
  } as unknown as S3Client
  return { client, objects, puts }
}

describe('S3 Object Lock audit anchor', () => {
  it('requires a retention period when enabled from environment', () => {
    expect(() => S3AuditAnchor.fromEnv({ [S3_AUDIT_BUCKET_ENV]: 'audit-bucket' }))
      .toThrow(`Set ${S3_AUDIT_RETENTION_DAYS_ENV} to a positive integer`)
  })

  it('writes each record with conditional creation and compliance retention', async () => {
    const { client, puts } = memoryS3()
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-anchor-'))
    const trail = new AuditTrail(root, undefined, anchor)
    await trail.append({ subject: 'run-1', action: 'run.started', operator: 'cli' })

    expect(puts).toHaveLength(1)
    expect(puts[0]).toMatchObject({
      Bucket: 'audit-bucket',
      ChecksumAlgorithm: 'SHA256',
      IfNoneMatch: '*',
      ObjectLockMode: 'COMPLIANCE',
      ContentType: 'application/json',
    })
    expect(puts[0].ObjectLockRetainUntilDate?.getTime()).toBeGreaterThan(Date.now())
  })

  it('anchors the existing trail on first use and verifies it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-legacy-'))
    const legacy = new AuditTrail(root)
    const first = await legacy.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const second = await legacy.append({ subject: 'b', action: 'run.completed', operator: 'cli' })
    const { client } = memoryS3()
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const upgraded = new AuditTrail(root, undefined, anchor)
    const third = await upgraded.append({ subject: 'c', action: 'run.completed', operator: 'cli' })

    await expect(anchor.compare(root, await upgraded.read())).resolves.toMatchObject({
      status: 'match',
      anchoredEntries: 3,
      trailEntries: 3,
    })
    expect([first.hash, second.hash, third.hash]).toHaveLength(3)
  })

  it('keeps concurrent audit appends in sequence remotely', async () => {
    const { client } = memoryS3()
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-concurrent-'))
    const trail = new AuditTrail(root, undefined, anchor)
    const results = await Promise.all([
      trail.append({ subject: 'a', action: 'run.started', operator: 'cli' }),
      trail.append({ subject: 'b', action: 'run.completed', operator: 'cli' }),
    ])

    expect(results.map(entry => entry.subject)).toEqual(['a', 'b'])
    await expect(anchor.compare(root, await trail.read())).resolves.toMatchObject({
      status: 'match',
      anchoredEntries: 2,
    })
  })

  it('detects incomplete coverage, sequence gaps, and a shortened local trail', async () => {
    const { client, objects } = memoryS3()
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-anchor-'))
    const trail = new AuditTrail(root, undefined, anchor)
    await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await trail.append({ subject: 'b', action: 'run.completed', operator: 'cli' })
    const entries = await trail.read()
    const prefix = [...objects.keys()][0].split('/').slice(0, -1).join('/')
    const lastKey = [...objects.keys()][1]
    objects.delete(lastKey)
    await expect(anchor.compare(root, entries)).resolves.toMatchObject({ status: 'incomplete' })

    objects.set(`${prefix}/000000000001.json`, JSON.stringify(entries[1]))
    objects.delete(`${prefix}/000000000000.json`)
    await expect(anchor.compare(root, entries)).resolves.toMatchObject({ status: 'diverged', index: 0 })
    objects.set(`${prefix}/000000000000.json`, JSON.stringify(entries[0]))
    await expect(anchor.compare(root, entries.slice(0, 1))).resolves.toMatchObject({
      status: 'diverged',
      index: 1,
    })
  })

  it('detects an anchored record whose content differs', async () => {
    const { client, objects } = memoryS3()
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-anchor-'))
    const trail = new AuditTrail(root, undefined, anchor)
    await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const key = [...objects.keys()][0]
    objects.set(key, objects.get(key)!.replace('run.started', 'run.failed'))

    await expect(anchor.compare(root, await trail.read())).resolves.toMatchObject({
      status: 'diverged',
      index: 0,
    })
  })

  it('keeps the local trail entry and reports a remote write failure', async () => {
    const client = { send: async () => { throw new Error('remote unavailable') } } as unknown as S3Client
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-anchor-'))
    const trail = new AuditTrail(root, undefined, anchor)

    await expect(trail.append({ subject: 'a', action: 'run.started', operator: 'cli' }))
      .rejects.toThrow('remote unavailable')
    expect(await trail.read()).toHaveLength(1)
  })

  it('rejects an anchor record that differs from the local trail at the same index', async () => {
    const { client } = memoryS3()
    const anchor = new S3AuditAnchor({ bucket: 'audit-bucket', retentionDays: 365, client })
    const root = await mkdtemp(join(tmpdir(), 'othrys-s3-anchor-'))
    const trail = new AuditTrail(root, undefined, anchor)
    await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await expect(anchor.append(root, {
      subject: 'rewritten',
      action: 'run.started',
      operator: 'cli',
      correlationId: 'rewritten',
      at: new Date().toISOString(),
      previousHash: 'genesis',
      hash: 'not-the-anchored-hash',
    })).rejects.toThrow('S3 audit anchor diverges from the local trail at entry 0')
  })
})
