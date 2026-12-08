import { execFile } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'

import { applyCommit } from './commit-actions'

const execFileAsync = promisify(execFile)

installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''

async function git(args: string[], cwd = repoPath): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function commitFile(name: string, content: string, message: string): Promise<string> {
  await writeFile(join(repoPath, name), content)
  await git(['add', name])
  await git(['commit', '-q', '-m', message])
  return git(['rev-parse', 'HEAD'])
}

function encodeSshString(value: Buffer | string): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(bytes.length, 0)
  return Buffer.concat([header, bytes])
}

// Encode directly instead of ssh2Utils.generateKeyPairSync, which strips leading 0x00 bytes from Ed25519 pubkeys (~1/256 failure).
function generateEd25519OpenSshKeyPair(): { privateKey: string; publicKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' }
  })
  // RFC 8410 SPKI ends with the raw 32-byte public key; PKCS8 ends with the raw 32-byte seed.
  const pubRaw = publicKey.subarray(-32)
  const seed = privateKey.subarray(-32)
  const keyType = encodeSshString('ssh-ed25519')
  const pubBlob = Buffer.concat([keyType, encodeSshString(pubRaw)])
  const checkInt = randomBytes(4)
  const unpaddedPrivate = Buffer.concat([
    checkInt,
    checkInt,
    keyType,
    encodeSshString(pubRaw),
    encodeSshString(Buffer.concat([seed, pubRaw])),
    encodeSshString('')
  ])
  const padLen = (8 - (unpaddedPrivate.length % 8)) % 8
  const padding = Buffer.from(Array.from({ length: padLen }, (_, index) => index + 1))
  const count = Buffer.allocUnsafe(4)
  count.writeUInt32BE(1, 0)
  const blob = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'ascii'),
    encodeSshString('none'),
    encodeSshString('none'),
    encodeSshString(Buffer.alloc(0)),
    count,
    encodeSshString(pubBlob),
    encodeSshString(Buffer.concat([unpaddedPrivate, padding]))
  ])
  const body =
    blob
      .toString('base64')
      .match(/.{1,64}/g)
      ?.join('\n') ?? ''
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `ssh-ed25519 ${pubBlob.toString('base64')}\n`
  }
}

// An SSH signing key keeps the fixture off GnuPG, which this repo's real-Git tests cannot assume.
async function configureSshSigning(): Promise<void> {
  const key = generateEd25519OpenSshKeyPair()
  const keyPath = join(scratchDir, 'signing-key')
  await Promise.all([
    writeFile(keyPath, key.privateKey, { mode: 0o600 }),
    writeFile(`${keyPath}.pub`, key.publicKey, { mode: 0o644 })
  ])
  await git(['config', 'gpg.format', 'ssh'])
  // Pin the default signer so a global gpg.ssh.program (e.g. op-ssh-sign) cannot take over.
  await git(['config', 'gpg.ssh.program', 'ssh-keygen'])
  await git(['config', 'user.signingkey', keyPath])
  await git(['config', 'commit.gpgsign', 'true'])
}

beforeEach(async () => {
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-commit-actions-'))
  repoPath = join(scratchDir, 'repo')
  await mkdir(repoPath, { recursive: true })
  await git(['init', '-q'])
  await git(['config', 'user.email', 'commit-actions@example.invalid'])
  await git(['config', 'user.name', 'Commit Actions'])
  // The reported trigger: log.showSignature makes `git show` also print the signature.
  await git(['config', 'log.showSignature', 'true'])
  await configureSshSigning()
})

afterEach(async () => {
  await removeTree(scratchDir)
})

describe('applyCommit against the real Git binary', () => {
  it('reverts a signed commit while log.showSignature is on', async () => {
    const base = await commitFile('one.txt', 'one\n', 'one')
    const signed = await commitFile('two.txt', 'two\n', 'two')
    expect(await git(['cat-file', '-p', signed])).toContain('BEGIN SSH SIGNATURE')

    const result = await applyCommit(repoPath, 'revert', signed)

    expect(result.outcome).toBe('landed')
    expect(await git(['rev-parse', 'HEAD'])).toBe(result.commitId)
    expect(await git(['rev-parse', 'HEAD~1'])).toBe(signed)
    expect(await git(['rev-parse', 'HEAD~2'])).toBe(base)
  })
})
