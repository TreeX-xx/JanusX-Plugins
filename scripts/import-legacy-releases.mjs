import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const target = 'TreeX-xx/JanusX-Plugins'
const origin = 'https://github.com/TreeX-xx/JanusX/releases'
const checkOnly = process.argv.includes('--check')
const { GITHUB_REPOSITORY, GITHUB_SHA } = process.env
if (!checkOnly && (GITHUB_REPOSITORY !== target || !/^[0-9a-f]{40}$/.test(GITHUB_SHA ?? ''))) {
  throw new Error('Run the import from the official release repository workflow.')
}
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const gh = (...args) => run('gh', args)
const apiPath = `repos/${target}/releases`
const inventory = JSON.parse(await readFile(new URL('../.github/legacy-plugin-releases.json', import.meta.url), 'utf8'))
const existing = checkOnly ? [] : JSON.parse(gh('api', '--paginate', '--slurp', `${apiPath}?per_page=100`)).flat()
const versions = new Set()
const stage = await mkdtemp(join(tmpdir(), 'janusx-legacy-releases-'))

function assertAsset(release, filename, bytes, sha256) {
  const asset = release.assets.find(item => item.name === filename)
  if (!asset || asset.state !== 'uploaded' || asset.size !== bytes || asset.digest !== `sha256:${sha256}`) {
    throw new Error(`Unexpected release attachment: ${filename}`)
  }
}

try {
  for (const { id, version, desktopTag, bytes, sha256 } of inventory) {
    const slug = /^official\.([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/.exec(id)?.[1]
    const tag = `${slug}-v${version}`
    if (!slug || !/^\d+\.\d+\.\d+$/.test(version) || !/^(?:blueprint-)?v\d+\.\d+\.\d+$/.test(desktopTag)
      || !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 71 * 1024 * 1024
      || versions.has(tag)) {
      throw new Error(`Invalid legacy inventory entry: ${id} ${version}`)
    }
    versions.add(tag)
    const filename = `${id}-${version}.jxp`
    const release = existing.find(item => item.tag_name === tag)
    if (release?.prerelease) throw new Error(`Expected a stable release for ${tag}`)
    if (release && !release.draft) {
      assertAsset(release, filename, bytes, sha256)
      console.log(`Already published: ${tag}`)
      continue
    }

    const file = join(stage, filename)
    run('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https',
      '--retry', '2', '--max-time', '60', '--max-filesize', String(bytes), '--output', file, `${origin}/download/${desktopTag}/${filename}`])
    const contents = await readFile(file)
    if (contents.length !== bytes || createHash('sha256').update(contents).digest('hex') !== sha256) {
      throw new Error(`Original attachment changed: ${filename}`)
    }
    if (checkOnly) {
      console.log(`Verified source: ${tag}`)
      continue
    }

    const notes = join(stage, 'notes.md')
    await writeFile(notes, `JanusX 官方插件 ${slug} ${version}。此版本保留原发布包的字节和签名。\n\n[原发布记录](${origin}/tag/${desktopTag})\n`)
    if (release) {
      if (release.assets.some(item => item.name === filename)) assertAsset(release, filename, bytes, sha256)
      else gh('release', 'upload', tag, file, '--repo', target)
      gh('release', 'edit', tag, '--draft=false', '--latest=false', '--repo', target)
    } else {
      gh('release', 'create', tag, file, '--target', GITHUB_SHA, '--title', tag, '--notes-file', notes,
        '--latest=false', '--repo', target)
    }
    const published = JSON.parse(gh('api', `${apiPath}/tags/${tag}`))
    if (published.draft || published.prerelease) throw new Error(`Release is not public and stable: ${tag}`)
    assertAsset(published, filename, bytes, sha256)
    console.log(`Published: ${tag}`)
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
