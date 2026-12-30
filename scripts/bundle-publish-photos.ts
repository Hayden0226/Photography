import { cp, mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

import consola from 'consola'
import sharp from 'sharp'

// GitHub Pages 的站点体积上限很低，原图直接全量发布会让部署丢掉 /photos/ 目录。
// 这里只压缩“发布用”的大图副本，私人仓库里的原图保持不动。
const PHOTOS_ROOT = path.resolve(process.cwd(), process.env.AFILMORY_PHOTOS_PATH || 'photos')
const DIST_PHOTOS_DIR = path.resolve(process.cwd(), process.env.AFILMORY_PUBLISH_PHOTOS_DIR || 'apps/web/dist/photos')
const COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024
const MAX_EDGE = 3200
const JPEG_QUALITY = 85
const CONCURRENCY = 4

const JPEG_EXTENSIONS = new Set(['.jpg', '.jpeg'])

async function collectFiles(dir: string, relative = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue

    const entryRelative = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (entryRelative === 'incoming') continue
      files.push(...(await collectFiles(path.join(dir, entry.name), entryRelative)))
    } else if (entry.isFile()) {
      files.push(entryRelative)
    }
  }

  return files
}

interface BundleResult {
  compressed: boolean
  sourceBytes: number
  outputBytes: number
}

async function bundleFile(relativePath: string): Promise<BundleResult> {
  const sourcePath = path.join(PHOTOS_ROOT, relativePath)
  const targetPath = path.join(DIST_PHOTOS_DIR, relativePath)
  await mkdir(path.dirname(targetPath), { recursive: true })

  const sourceBytes = (await stat(sourcePath)).size
  const extension = path.extname(relativePath).toLowerCase()

  if (JPEG_EXTENSIONS.has(extension)) {
    const metadata = await sharp(sourcePath).metadata()
    const longEdge = Math.max(metadata.width ?? 0, metadata.height ?? 0)

    if (sourceBytes > COMPRESS_THRESHOLD_BYTES || longEdge > MAX_EDGE) {
      await sharp(sourcePath)
        .rotate()
        .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
        .toFile(targetPath)

      const outputBytes = (await stat(targetPath)).size
      return { compressed: true, sourceBytes, outputBytes }
    }
  }

  await cp(sourcePath, targetPath)
  return { compressed: false, sourceBytes, outputBytes: sourceBytes }
}

async function runPool(items: string[], worker: (item: string) => Promise<BundleResult>): Promise<BundleResult[]> {
  const results: BundleResult[] = Array.from({ length: items.length })
  let nextIndex = 0

  const runners = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (true) {
      const index = nextIndex++
      if (index >= items.length) return
      results[index] = await worker(items[index])
    }
  })

  await Promise.all(runners)
  return results
}

async function main() {
  const files = await collectFiles(PHOTOS_ROOT)
  await mkdir(DIST_PHOTOS_DIR, { recursive: true })
  const results = await runPool(files, bundleFile)

  const sourceBytes = results.reduce((sum, item) => sum + item.sourceBytes, 0)
  const outputBytes = results.reduce((sum, item) => sum + item.outputBytes, 0)
  const compressedCount = results.filter((item) => item.compressed).length

  consola.success(
    `已打包 ${files.length} 张发布用原图（压缩 ${compressedCount} 张）：${(sourceBytes / 1024 / 1024).toFixed(1)}MB -> ${(outputBytes / 1024 / 1024).toFixed(1)}MB`,
  )
}

void main()
