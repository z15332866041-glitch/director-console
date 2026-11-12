/**
 * 生成物落盘路径（项目相对，统一 POSIX 分隔符；DB 与 UI 里存的就是这个形式）。
 *
 * v13 起按集隔离：`生成/第NN集/段NN/段NN-Vx.mp4`
 * v13 之前是项目级：`生成/段NN/段NN-Vx.mp4`
 *
 * 旧文件原地保留、只读兜底（不迁移、不移动、不删除用户文件）：
 * 读版本/预览时先看 DB 里记录的相对路径，再补扫新目录，最后对默认集兜底扫旧扁平目录。
 */

const GENERATION_ROOT = '生成'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 集目录名：第01集 */
export function episodeDirTag(episodeNo: number): string {
  return `第${pad2(episodeNo)}集`
}

/** 段目录名：段01 */
export function segmentDirTag(segmentNo: number): string {
  return `段${pad2(segmentNo)}`
}

/** 视频文件名：段01-V1.mp4 */
export function videoFileName(segmentNo: number, version: number): string {
  return `${segmentDirTag(segmentNo)}-V${version}.mp4`
}

/** 项目相对段目录：生成/第01集/段01 */
export function generationSegmentDir(episodeNo: number, segmentNo: number): string {
  return `${GENERATION_ROOT}/${episodeDirTag(episodeNo)}/${segmentDirTag(segmentNo)}`
}

/** 项目相对视频文件：生成/第01集/段01/段01-V1.mp4 */
export function generationVideoFile(episodeNo: number, segmentNo: number, version: number): string {
  return `${generationSegmentDir(episodeNo, segmentNo)}/${videoFileName(segmentNo, version)}`
}

/** 分镜镜头单独生成的目录名：生成/第01集/分镜 */
export const SHOT_BOARD_DIR = '分镜'

/** 项目相对分镜镜头目录：生成/第01集/分镜 */
export function generationShotDir(episodeNo: number): string {
  return `${GENERATION_ROOT}/${episodeDirTag(episodeNo)}/${SHOT_BOARD_DIR}`
}

/** 分镜镜头文件名：段02-镜2-V1.mp4（镜号不补零，与段目录区分） */
export function shotVideoFileName(segmentNo: number, shotNo: number, version: number): string {
  return `${segmentDirTag(segmentNo)}-镜${shotNo}-V${version}.mp4`
}

/** 项目相对分镜镜头视频：生成/第01集/分镜/段02-镜2-V1.mp4 */
export function generationShotVideoFile(
  episodeNo: number,
  segmentNo: number,
  shotNo: number,
  version: number
): string {
  return `${generationShotDir(episodeNo)}/${shotVideoFileName(segmentNo, shotNo, version)}`
}

/** v13 之前的项目级段目录：生成/段01（只读兜底，不再写入） */
export function legacySegmentDir(segmentNo: number): string {
  return `${GENERATION_ROOT}/${segmentDirTag(segmentNo)}`
}

/** 从 `段NN-Vx.(mp4|webm|mov)` 提取版本号；不是成片文件返回 null。 */
export function videoVersionFromName(name: string): number | null {
  const m = /^段\d+-V(\d+)\.(mp4|webm|mov)$/i.exec(name)
  if (!m) return null
  const version = Number(m[1])
  return Number.isFinite(version) ? version : null
}
