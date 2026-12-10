/**
 * 转写稿「保存时同步落盘」的纯逻辑（不依赖 Obsidian）：
 * - 各来源是否在保存时覆盖同步转写稿
 * - 同一条音频对应的逐字稿 md 路径与正文
 *
 * 讯飞（local）转写完成与面板防抖保存都走这里；听记（tingji）的 md
 * 在导入时按发言人格式渲染，不再被纯文本覆盖。
 */
import type { SessionSource } from "../types.ts";
import { buildTranscriptPathForAudio } from "./audio-naming.ts";

/** 各来源的转写稿落盘策略（V17 新来源在此加一行） */
export const SESSION_TRANSCRIPT_WRITE_POLICY: Record<SessionSource, { syncOnSave: boolean }> = {
	local: { syncOnSave: true },
	tingji: { syncOnSave: false },
};

/** 保存会话时是否需要覆盖同步转写稿 md */
export function shouldSyncTranscriptOnSave(source: SessionSource): boolean {
	return SESSION_TRANSCRIPT_WRITE_POLICY[source]?.syncOnSave ?? false;
}

export interface TranscriptSyncPlan {
	/** 逐字稿 md 路径：同一条音频始终同一路径，编辑时覆盖而非新建副本 */
	path: string;
	content: string;
}

/** 生成转写稿同步计划；音频路径无效或转写稿为空返回 null */
export function planTranscriptSync(audioPath: string, transcript: string): TranscriptSyncPlan | null {
	if (!transcript.trim()) return null;
	const path = buildTranscriptPathForAudio(audioPath);
	if (!path) return null;
	return { path, content: `${transcript.replace(/\s+$/, "")}\n` };
}
