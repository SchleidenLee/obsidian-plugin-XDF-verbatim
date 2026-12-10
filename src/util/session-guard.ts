/**
 * 会话守卫的纯判定逻辑（不依赖 Obsidian），便于单测。
 * - 听记导入的忙碌守卫
 * - 重绑找回时保护 tingji 会话不被 webm 空会话覆盖
 */
import type { Session, SessionState } from "../types";

/** 忙到不能开始听记导入的会话状态：上传 / 转写 / 整理 / 写入 */
const BUSY_SESSION_STATES: SessionState[] = ["uploading", "transcribing", "organizing", "writing"];

/**
 * 录音中（含暂停）或转写 / 整理 / 写入进行中 → 不允许开始听记导入。
 * sessionState 为 null（无会话）时只看录音器。
 */
export function isImportBusy(
	sessionState: SessionState | null | undefined,
	recorderActive: boolean,
): boolean {
	if (recorderActive) return true;
	if (sessionState === null || sessionState === undefined) return false;
	return BUSY_SESSION_STATES.includes(sessionState);
}

/**
 * 当前会话是否是需要保护的 tingji 会话，且音频位于给定例会附件目录内。
 * 用于重绑找回：不得用 webm 空会话覆盖听记会话的转写稿 / 整理稿。
 */
export function isTingjiSessionInFolder(
	session: Pick<Session, "source" | "tingjiFileId" | "audioPath"> | null | undefined,
	attachmentDir: string,
): boolean {
	if (!session) return false;
	if (session.source !== "tingji" && !session.tingjiFileId) return false;
	return isPathInFolder(session.audioPath, attachmentDir);
}

/** path 是否位于 folder 目录下（folder 去掉尾部斜杠后按 `folder/` 前缀判断） */
export function isPathInFolder(path: string, folder: string): boolean {
	if (!path || !folder) return false;
	const dir = folder.replace(/\/+$/, "");
	if (!dir) return false;
	return path.startsWith(`${dir}/`);
}
