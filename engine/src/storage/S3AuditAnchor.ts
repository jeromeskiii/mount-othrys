import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { hashAuditEntry } from './AuditTrail.js'
import type { AuditEntry } from './AuditTrail.js'

export const S3_AUDIT_BUCKET_ENV = 'OTHRYS_AUDIT_S3_BUCKET'
export const S3_AUDIT_PREFIX_ENV = 'OTHRYS_AUDIT_S3_PREFIX'
export const S3_AUDIT_REGION_ENV = 'OTHRYS_AUDIT_S3_REGION'
export const S3_AUDIT_RETENTION_DAYS_ENV = 'OTHRYS_AUDIT_S3_RETENTION_DAYS'

export interface S3AnchorComparison {
  status: 'match' | 'diverged' | 'missing' | 'incomplete'
  anchoredEntries: number
  trailEntries: number
  index?: number
  reason?: string
}

/**
 * Append-only S3 Object Lock anchor. Configure a versioned Object Lock bucket
 * and grant only the required PutObject, GetObject, and ListBucket permissions.
 */
export class S3AuditAnchor {
  private readonly client: S3Client
  private readonly bucket: string
  private readonly prefix: string
  private readonly retentionDays: number

  constructor(options: {
    bucket: string
    prefix?: string
    retentionDays: number
    region?: string
    client?: S3Client
  }) {
    if (!Number.isSafeInteger(options.retentionDays) || options.retentionDays < 1
      || Date.now() + options.retentionDays * 86_400_000 > 8.64e15) {
      throw new Error('S3 audit anchor retention days must be a positive integer')
    }
    this.bucket = options.bucket
    this.prefix = (options.prefix ?? 'mount-othrys/audit').replace(/^\/+|\/+$/g, '')
    this.retentionDays = options.retentionDays
    this.client = options.client ?? new S3Client(options.region ? { region: options.region } : {})
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): S3AuditAnchor | undefined {
    const bucket = env[S3_AUDIT_BUCKET_ENV]?.trim()
    if (!bucket) return undefined
    const retentionDays = Number(env[S3_AUDIT_RETENTION_DAYS_ENV])
    if (!Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new Error(`Set ${S3_AUDIT_RETENTION_DAYS_ENV} to a positive integer when enabling S3 anchoring`)
    }
    return new S3AuditAnchor({
      bucket,
      prefix: env[S3_AUDIT_PREFIX_ENV]?.trim() || undefined,
      retentionDays,
      region: env[S3_AUDIT_REGION_ENV]?.trim() || undefined,
    })
  }

  /** Store the missing legacy baseline, then this entry, as locked objects. */
  async append(workdir: string, entry: AuditEntry, baseline: AuditEntry[] = []): Promise<void> {
    const keyPrefix = this.workdirPrefix(workdir)
    const expected = [...baseline, entry]
    const indexes = await this.listIndexes(keyPrefix)
    for (const [position, index] of indexes.entries()) {
      if (position !== index) throw new Error('S3 audit anchor has a gap in its entry sequence')
    }
    if (indexes.length > expected.length) {
      const anchored = await this.getEntry(keyPrefix, expected.length - 1)
      if (anchored.hash === entry.hash && hashAuditEntry(anchored) === anchored.hash) return
      throw new Error('S3 audit anchor is ahead of the local trail')
    }
    if (indexes.length > 0) {
      const tip = await this.getEntry(keyPrefix, indexes.length - 1)
      if (tip.hash !== expected[indexes.length - 1]?.hash || hashAuditEntry(tip) !== tip.hash) {
        throw new Error(`S3 audit anchor diverges from the local trail at entry ${indexes.length - 1}`)
      }
    }
    if (indexes.length === expected.length) return
    for (let index = indexes.length; index < expected.length; index += 1) {
      const record = expected[index]
      await this.putImmutable(`${keyPrefix}/${String(index).padStart(12, '0')}.json`, record)
    }
  }

  async compare(workdir: string, trail: AuditEntry[]): Promise<S3AnchorComparison> {
    const keyPrefix = this.workdirPrefix(workdir)
    const indexes = await this.listIndexes(keyPrefix)
    if (indexes.length === 0) {
      return { status: 'missing', anchoredEntries: 0, trailEntries: trail.length }
    }

    for (const [position, index] of indexes.entries()) {
      if (index !== position) {
        return {
          status: 'diverged',
          anchoredEntries: indexes.length,
          trailEntries: trail.length,
          index: position,
          reason: 'S3 anchor has a gap in its entry sequence',
        }
      }
      if (index >= trail.length) {
        return {
          status: 'diverged',
          anchoredEntries: indexes.length,
          trailEntries: trail.length,
          index: trail.length,
          reason: 'S3 anchor holds entries missing from the local trail',
        }
      }
      const remote = await this.getEntry(keyPrefix, index)
      if (remote.hash !== trail[index].hash || hashAuditEntry(remote) !== remote.hash) {
        return {
          status: 'diverged',
          anchoredEntries: indexes.length,
          trailEntries: trail.length,
          index,
          reason: 'record does not match the S3 anchor',
        }
      }
    }
    if (indexes.length < trail.length) {
      return {
        status: 'incomplete',
        anchoredEntries: indexes.length,
        trailEntries: trail.length,
        reason: 'S3 anchor holds fewer entries than the local trail',
      }
    }
    return { status: 'match', anchoredEntries: indexes.length, trailEntries: trail.length }
  }

  private async putImmutable(key: string, entry: AuditEntry): Promise<void> {
    const body = JSON.stringify(entry)
    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: 'application/json',
        ChecksumAlgorithm: 'SHA256',
        IfNoneMatch: '*',
        ObjectLockMode: 'COMPLIANCE',
        ObjectLockRetainUntilDate: new Date(Date.now() + this.retentionDays * 86_400_000),
      }))
    } catch (error) {
      const name = (error as { name?: string }).name
      const statusCode = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      if (name !== 'PreconditionFailed' && name !== 'ConditionalRequestConflict' && statusCode !== 412 && statusCode !== 409) {
        throw error
      }
      const existing = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      const existingBody = await existing.Body!.transformToString()
      if (createHash('sha256').update(existingBody).digest('hex') !== createHash('sha256').update(body).digest('hex')) {
        throw new Error(`S3 audit anchor already contains a different record at ${key}`)
      }
    }
  }

  private async listIndexes(keyPrefix: string): Promise<number[]> {
    const indexes: number[] = []
    let continuationToken: string | undefined
    do {
      const response = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: `${keyPrefix}/`,
        ContinuationToken: continuationToken,
      }))
      for (const item of response.Contents ?? []) {
        const key = item.Key
        if (!key?.startsWith(`${keyPrefix}/`) || !key.endsWith('.json')) continue
        const index = Number(key.slice(keyPrefix.length + 1, -5))
        if (Number.isInteger(index) && index >= 0) indexes.push(index)
      }
      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined
    } while (continuationToken)
    return indexes.sort((a, b) => a - b)
  }

  private async getEntry(keyPrefix: string, index: number): Promise<AuditEntry> {
    const response = await this.client.send(new GetObjectCommand({
      Bucket: this.bucket,
      Key: `${keyPrefix}/${String(index).padStart(12, '0')}.json`,
    }))
    return JSON.parse(await response.Body!.transformToString()) as AuditEntry
  }

  private workdirPrefix(workdir: string): string {
    const digest = createHash('sha256').update(resolve(workdir)).digest('hex')
    return `${this.prefix}/${digest}`
  }
}
