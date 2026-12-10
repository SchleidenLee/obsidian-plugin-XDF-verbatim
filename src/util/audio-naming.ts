/**
 * 录音文件命名约定（与 `util/vault.ts` 的 `uniquePath` 保持一致）：
 *   基础名：`yyyy-MM-dd {displayName}.webm`
 *   现行重名：`yyyy-MM-dd {displayName} N.webm`（空格 + 十进制数字，N 从 1 起）
 *   历史兼容：`yyyy-MM-dd {displayName} (N).webm`（只读兼容，新录制不再产生）
 *
 * 本模块不依赖 Obsidian，便于用纯逻辑测试覆盖命名与保护判断。
 */
import { buildAudioBaseName } from "./format.ts";
import type { SessionSource } from "../types.ts";

/** 转义正则特殊字符，用于把 displayName 拼进动态正则 */
export function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 判断不含扩展名的 basename（`TFile.basename` 语义）是否属于指定页面类型。
 * 日期前缀不限具体日期，避免跨零点或补录文件被漏掉。
 */
export function isOwnedAudioBasename(basename: string, displayName: string): boolean {
	const pattern = new RegExp(
		`^\\d{4}-\\d{2}-\\d{2} ${escapeRegExp(displayName)}(?: \\d+| \\(\\d+\\))?$`,
	);
	return pattern.test(basename);
}

/**
 * 判断会话音频路径是否属于「指定 attachmentDir + 指定页面类型」。
 *
 * 只看规范路径与命名，不依赖该文件是否仍在当前候选列表：
 * 即便磁盘候选变化（如重名文件被删），也据此保护已有转写稿 / 整理稿。
 */
export function isOwnedAudioPath(audioPath: string, attachmentDir: string, displayName: string): boolean {
	const dir = normalizeVaultPath(attachmentDir);
	const path = normalizeVaultPath(audioPath);
	const prefix = dir ? `${dir}/` : "";
	if (!prefix || !path.startsWith(prefix)) return false;

	const segment = path.slice(prefix.length);
	if (!segment || segment.includes("/")) return false;
	if (!/\.webm$/i.test(segment)) return false;

	return isOwnedAudioBasename(segment.slice(0, -".webm".length), displayName);
}

// ── 按来源参数化的落盘命名 / 找回 ───────────────────────
//
// 与本地录音同一套约定（displayName = 绑定页名）：
//   音频     `yyyy-MM-dd {displayName}.{音频后缀}`
//   逐字稿   `yyyy-MM-dd {displayName} 逐字稿.md`（仅当前听记来源落盘）
//   原始 JSON `yyyy-MM-dd {displayName} 逐字稿.json`
// webm 判定（isOwnedAudioPath）保持原语义，不放宽到 mp3。
// 命名与找回均按来源 + 后缀参数化，为 V17「讯飞转写稿落盘 + 两源找回合并」留接口；
// 讯飞侧本轮不接线，行为零变化。

/** 文件来源格式：webm=本地录音；tingji=听记（mp3 + 逐字稿） */
export type SessionFileFormat = "webm" | "tingji";

export interface SessionFileNamePlan {
	/** 音频基础名（不含扩展名） */
	audioBaseName: string;
	/** 音频扩展名（听记取服务端实际后缀，默认 mp3） */
	audioExtension: string;
	/** 逐字稿/原始文件基础名；webm 来源本轮无逐字稿，为 null */
	transcriptBaseName: string | null;
}

/**
 * 按来源与后缀生成一组落盘文件名规划（不触盘）。
 * 重名序号由 uniquePath 在写盘时追加；实际逐字稿基础名以落盘后的音频基础名为准。
 */
export function buildSessionFileNamePlan(
	date: Date,
	displayName: string,
	format: SessionFileFormat,
	audioExtension?: string,
): SessionFileNamePlan {
	const audioBaseName = buildAudioBaseName(date, displayName);
	if (format === "tingji") {
		return {
			audioBaseName,
			audioExtension: normalizeExtension(audioExtension, "mp3"),
			transcriptBaseName: buildTranscriptBaseName(audioBaseName),
		};
	}
	return {
		audioBaseName,
		audioExtension: normalizeExtension(audioExtension, "webm"),
		transcriptBaseName: null,
	};
}

/** 逐字稿基础名：音频基础名（含重名序号）+「 逐字稿」 */
export function buildTranscriptBaseName(audioBaseName: string): string {
	return `${audioBaseName} 逐字稿`;
}

/** 从音频路径（含目录）生成逐字稿基础名（不含扩展名）；无文件名返回 null */
export function buildTranscriptBaseNameForAudio(audioPath: string): string | null {
	const normalized = String(audioPath ?? "").replace(/\\/g, "/");
	// 空路径或目录路径（以分隔符结尾）不是音频文件
	if (!normalized || normalized.endsWith("/")) return null;
	const name = normalized.split("/").filter((segment) => segment.length > 0).pop() ?? "";
	const stem = name.replace(/\.[^.]+$/, "");
	return stem ? buildTranscriptBaseName(stem) : null;
}

/**
 * 从音频路径生成同目录逐字稿 md 路径（不触盘、不加重名序号）。
 * 用于本地录音转写稿同步：同一条录音始终对应同一份 md。
 */
export function buildTranscriptPathForAudio(audioPath: string): string | null {
	const base = buildTranscriptBaseNameForAudio(audioPath);
	if (!base) return null;
	const normalized = String(audioPath ?? "")
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "");
	const slash = normalized.lastIndexOf("/");
	const dir = slash === -1 ? "" : normalized.slice(0, slash);
	return dir ? `${dir}/${base}.md` : `${base}.md`;
}

/** 听记 mp3 路径识别；仅认 mp3，webm 仍只由 isOwnedAudioPath 判定 */
export function isOwnedMp3Path(audioPath: string, attachmentDir: string, displayName: string): boolean {
	const dir = normalizeVaultPath(attachmentDir);
	const path = normalizeVaultPath(audioPath);
	const prefix = dir ? `${dir}/` : "";
	if (!prefix || !path.startsWith(prefix)) return false;

	const segment = path.slice(prefix.length);
	if (!segment || segment.includes("/")) return false;
	if (!/\.mp3$/i.test(segment)) return false;

	return isOwnedAudioBasename(segment.slice(0, -".mp3".length), displayName);
}

/**
 * 逐字稿 basename 判定：返回对应音频基础名，不匹配返回 null。
 * 兼容音频重名序号（`... 1 逐字稿`）与 md 二次重名（`... 逐字稿 1`）。
 * 旧 hash 名（如 `xxx-transcript`）不匹配，避免误当听记找回。
 */
export function matchTranscriptBasename(basename: string, displayName: string): string | null {
	const pattern = new RegExp(
		`^(\\d{4}-\\d{2}-\\d{2} ${escapeRegExp(displayName)}(?: \\d+)?) 逐字稿(?: \\d+)?$`,
	);
	const match = pattern.exec(basename);
	return match ? match[1] : null;
}

/** 目录内文件的命名判定所需字段（与 TFile 解耦，便于单测） */
export interface NamingFileInfo {
	basename: string;
	extension: string;
	mtime: number;
}

/** 可接受的音频来源格式：后缀 + 对应会话来源（参数化，不写死在扫描主流程） */
export interface SessionAudioFormat {
	extension: string;
	source: SessionSource;
}

/** 当前两源默认格式：本地录音 webm、听记 mp3；后续新增来源只加一项 */
export const SESSION_AUDIO_FORMATS: readonly SessionAudioFormat[] = [
	{ extension: "webm", source: "local" },
	{ extension: "mp3", source: "tingji" },
];

const DEFAULT_TRANSCRIPT_ONLY_SOURCE: SessionSource = "tingji";
const DEFAULT_TRANSCRIPT_ONLY_EXTENSION = "mp3";

export interface SessionFilePair {
	source: SessionSource;
	/** 目录内音频完整路径；音频缺失（仅回稿）时为同前缀兜底路径 */
	audioPath: string;
	/** 目录内逐字稿完整路径；缺失为 null（降级为仅音频） */
	transcriptPath: string | null;
	hasAudio: boolean;
	/** 音频文件的修改时间（选最新录音的依据；逐字稿只做配对） */
	mtime: number;
}

export interface FindSessionFileOptions {
	/** 音频缺失时允许仅凭逐字稿返回候选（听记 mp3 被删仍可回稿） */
	allowTranscriptOnly?: boolean;
	/** 仅回稿时的来源与兜底音频后缀 */
	transcriptOnlySource?: SessionSource;
	transcriptOnlyExtension?: string;
}

/**
 * 两源统一的重绑找回：在目录文件中找属于 displayName 的最新「音频+逐字稿」对。
 * 输入参数：目录 + 页面名 + 可接受音频格式集合（后缀→来源）。
 * - 逐字稿缺失时降级为仅音频（兼容历史无落盘文件的旧数据）
 * - 逐字稿只认统一命名（`yyyy-MM-dd {displayName}[ N] 逐字稿`），旧 hash 名与相近前缀忽略
 * - 音频缺失时可仅回稿，返回同前缀兜底路径并标记 hasAudio=false
 */
export function findLatestSessionFilePair(
	attachmentDir: string,
	files: readonly NamingFileInfo[],
	displayName: string,
	formats: readonly SessionAudioFormat[] = SESSION_AUDIO_FORMATS,
	options: FindSessionFileOptions = {},
): SessionFilePair | null {
	const dir = normalizeVaultPath(attachmentDir);
	const joinPath = (basename: string, extension: string): string => {
		const name = extension ? `${basename}.${extension}` : basename;
		return dir ? `${dir}/${name}` : name;
	};

	const sourceByExtension = new Map<string, SessionSource>();
	for (const format of formats) {
		const extension = format.extension.replace(/^\.+/, "").trim().toLowerCase();
		if (extension) sourceByExtension.set(extension, format.source);
	}

	// 先按音频基础名索引最新的逐字稿 md
	const transcripts = new Map<string, NamingFileInfo>();
	for (const file of files) {
		if (file.extension.toLowerCase() !== "md") continue;
		const audioBaseName = matchTranscriptBasename(file.basename, displayName);
		if (!audioBaseName) continue;
		const existing = transcripts.get(audioBaseName);
		if (!existing || file.mtime > existing.mtime) transcripts.set(audioBaseName, file);
	}

	let latest: SessionFilePair | null = null;
	for (const file of files) {
		const extension = file.extension.toLowerCase();
		const source = sourceByExtension.get(extension);
		if (!source) continue;
		if (!isOwnedAudioBasename(file.basename, displayName)) continue;

		const transcript = transcripts.get(file.basename);
		if (latest && file.mtime <= latest.mtime) continue;

		latest = {
			source,
			audioPath: joinPath(file.basename, extension),
			transcriptPath: transcript ? joinPath(transcript.basename, "md") : null,
			hasAudio: true,
			mtime: file.mtime,
		};
	}

	// 音频缺失（如听记 mp3 被删）：允许仅凭最新逐字稿回稿
	if (!latest && options.allowTranscriptOnly) {
		const source = options.transcriptOnlySource ?? DEFAULT_TRANSCRIPT_ONLY_SOURCE;
		const extension = (options.transcriptOnlyExtension ?? DEFAULT_TRANSCRIPT_ONLY_EXTENSION)
			.replace(/^\.+/, "")
			.trim()
			.toLowerCase();
		for (const [audioBaseName, transcript] of transcripts) {
			if (latest && transcript.mtime <= latest.mtime) continue;
			latest = {
				source,
				audioPath: joinPath(audioBaseName, extension),
				transcriptPath: joinPath(transcript.basename, "md"),
				hasAudio: false,
				mtime: transcript.mtime,
			};
		}
	}

	return latest;
}

/** 规范化扩展名：去前导点/空白，仅接受字母数字；否则回落默认值 */
function normalizeExtension(value: string | undefined, fallback: string): string {
	const cleaned = String(value ?? "")
		.replace(/^\.+/, "")
		.trim()
		.toLowerCase();
	return /^[a-z0-9]+$/.test(cleaned) ? cleaned : fallback;
}

/** Obsidian 路径以 `/` 分隔；去掉首尾分隔符，并兼容传入 Windows 反斜杠 */
function normalizeVaultPath(path: string): string {
	return String(path ?? "")
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "");
}
