/**
 * 东方听记（Tingji）模块：类型、常量与错误。
 *
 * 本目录零 Obsidian 依赖、不做任何文件 I/O，整目录可拷贝给其他插件复用。
 * 接口与字段口径以 references/xdf-tingji-skill/SKILL.md 与真实录音实测为准。
 */

/** 用户设置在 data.json 里的听记配置 */
export interface TingjiSettings {
	/** 东方听记 Web「设置 → 连接 AI 工具」申请的 Token */
	token: string;
	/** 网关地址（prod） */
	gatewayBaseUrl: string;
	/** 单次请求超时（ms） */
	requestTimeoutMs: number;
	/** 转写状态轮询间隔（ms） */
	pollIntervalMs: number;
	/** 转写状态轮询总超时（ms） */
	pollTimeoutMs: number;
}

export const DEFAULT_TINGJI_SETTINGS: TingjiSettings = {
	token: "",
	gatewayBaseUrl: "https://gw-xeasy.xdf.cn/srv-notes-web-sign",
	requestTimeoutMs: 30_000,
	pollIntervalMs: 5_000,
	pollTimeoutMs: 300_000,
};

/** 网关通道凭证（与技能包 assets/gateway.channel.json 一致；通道级凭证，非用户个人密钥） */
export const CHANNEL_APP_ID = "note_tingji";
export const CHANNEL_APP_SECRET = "14b7079ca2b811f1ad780017fa067631";

/** 列表检索范围 → 后端 dataScope */
export type DataScope = "accessible" | "mine" | "shared";
export const DATA_SCOPE_CODE: Record<DataScope, number> = {
	accessible: 0,
	mine: 1,
	shared: 2,
};

/** 转写状态：0 录音中 / 1 转写中 / 2 成功 / 3 失败 */
export const AudioProcessStatus = {
	Recording: 0,
	Processing: 1,
	Success: 2,
	Failed: 3,
} as const;
export type AudioProcessStatus = (typeof AudioProcessStatus)[keyof typeof AudioProcessStatus];

/** 状态兜底文案（后端 *StatusText 缺失时使用） */
export const AUDIO_PROCESS_STATUS_TEXT: Record<number, string> = {
	0: "录音中",
	1: "转写中",
	2: "转写成功",
	3: "转写失败",
};

export interface ListQuery {
	/** 默认 "mine"（我创建的） */
	scope?: DataScope;
	/** 默认 1 */
	pageNo?: number;
	/** 默认 20 */
	pageSize?: number;
	/** yyyy-MM-dd（本地日期）；不传则默认最近 7 天 */
	startTime?: string;
	/** yyyy-MM-dd（本地日期） */
	endTime?: string;
	keyword?: string;
}

/** 列表条目：字段口径按 SKILL.md，标题一律用 title，禁用 aiAudioTitle 顶替 */
export interface TingjiListItem {
	fileId: string;
	title: string;
	aiAudioTitle: string;
	createTime: string;
	duration: number;
	durationText: string;
	fileSizeText: string;
	employeeName: string;
	audioProcessStatus: number;
	audioProcessStatusText: string;
	myPermission: number;
	sourceChannelText: string;
}

export interface TingjiListResult {
	records: TingjiListItem[];
	total: number;
}

/** 详情：注意 AI 关键词字段叫 aiKeyword（列表叫 keyword） */
export interface TingjiDetail {
	fileId: string;
	title: string;
	aiAudioTitle: string;
	createTime: string;
	duration: number;
	durationText: string;
	fileSizeText: string;
	employeeName: string;
	audioProcessStatus: number;
	audioProcessStatusText: string;
	myPermission: number;
	aiKeyword: string[];
}

/**
 * 转写段落：真实返回 data.sentences[]，字段
 * sentenceId / speakerId / speakerName / context / orderNo / sentenceStartMs / sentenceEndMs / duration。
 */
export interface TingjiTranscriptSegment {
	speaker: string;
	speakerId?: string;
	text: string;
	startMs: number;
	endMs: number;
	orderNo: number;
}

export interface TingjiTranscriptResult {
	segments: TingjiTranscriptSegment[];
	/** 发言人行文本（`发言人：正文` 按 orderNo 排序，\n 分隔），可直接填 session.transcript */
	text: string;
	/** 后端原始 JSON（完整响应信封），原样落盘不丢信息 */
	raw: unknown;
}

/** 音频下载信息：预签名 URL 有效期有限，需即时拉取 */
export interface AudioDownloadInfo {
	fileUrl: string;
	fileName: string;
}

export class TingjiError extends Error {
	readonly code: string;
	readonly httpStatus?: number;

	constructor(message: string, code: string, httpStatus?: number) {
		super(message);
		this.name = "TingjiError";
		this.code = code;
		this.httpStatus = httpStatus;
	}

	/** Token 无效或过期 → 引导用户重新申请 */
	isAuthError(): boolean {
		return this.httpStatus === 401 || this.code === "401";
	}

	/** 无下载权限（L2 不足，后端返回 A0300） */
	isPermissionError(): boolean {
		return this.code === "A0300";
	}
}
