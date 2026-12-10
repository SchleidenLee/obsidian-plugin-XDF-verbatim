/**
 * 东方听记客户端：HTTP 适配器注入 + 只读端点封装。
 *
 * - 适配器由宿主注入（默认实现见 src/providers/tingji.ts，走 Obsidian requestUrl），
 *   本文件保持零 Obsidian 依赖，整目录可拷贝。
 * - 本模块不做任何文件 I/O：音频 / 转写稿落盘由宿主决定。
 *
 * 端点（与技能包 references/xdf-tingji-skill/src/commands.js 对齐）：
 *   POST /audio/my-list                 列表（默认 dataScope=mine、近 7 天）
 *   GET  /audio/skill/info?fileId=      详情 / 转写状态
 *   POST /audio/transcription           发言人转写原文（audioProcessStatus=2 才可拉）
 *   GET  /audio/download/audio?fileId=  预签名音频下载地址 + 文件名
 */
import type {
	AudioDownloadInfo,
	ListQuery,
	TingjiDetail,
	TingjiListItem,
	TingjiListResult,
	TingjiSettings,
	TingjiTranscriptResult,
	TingjiTranscriptSegment,
} from "./types.ts";
import {
	AUDIO_PROCESS_STATUS_TEXT,
	AudioProcessStatus,
	CHANNEL_APP_ID,
	CHANNEL_APP_SECRET,
	DATA_SCOPE_CODE,
	DEFAULT_TINGJI_SETTINGS,
	TingjiError,
} from "./types.ts";
import { buildGatewaySignHeaders } from "./signing.ts";

const DEFAULT_PAGE_SIZE = 20;
const DEFAULT_WINDOW_DAYS = 7;
const SUCCESS_CODE = "1";
const LIST_PATH = "/audio/my-list";
const DETAIL_PATH = "/audio/skill/info";
const TRANSCRIPTION_PATH = "/audio/transcription";
const DOWNLOAD_AUDIO_PATH = "/audio/download/audio";

// ─── HTTP 适配器契约 ───────────────────────────────────────

export interface TingjiHttpRequest {
	url: string;
	method: "GET" | "POST";
	headers: Record<string, string>;
	/** JSON 字符串；GET 时为 undefined */
	body?: string;
}

export interface TingjiHttpResponse {
	status: number;
	text: string;
}

export interface TingjiHttpBinaryResponse {
	status: number;
	contentType: string;
	/** 二进制成功时为 ArrayBuffer；JSON 信封时为 null 并带 json */
	buffer: ArrayBuffer | null;
	json?: unknown;
}

export type TingjiHttpAdapter = (req: TingjiHttpRequest) => Promise<TingjiHttpResponse>;
export type TingjiBinaryAdapter = (req: TingjiHttpRequest) => Promise<TingjiHttpBinaryResponse>;

export interface TingjiClientDeps {
	settings: TingjiSettings;
	http: TingjiHttpAdapter;
	httpBinary: TingjiBinaryAdapter;
}

// ─── 纯函数（导出供宿主与单测） ────────────────────────────

/** Date → 本地日期 yyyy-MM-dd（禁止用 toISOString，UTC 会漏掉北京时间清晨的录音） */
export function formatLocalDate(date: Date): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/** 最近 N 天（含当天）的本地日期窗；start = now - (days-1) 天 */
export function buildLocalDateWindow(now: Date, days = DEFAULT_WINDOW_DAYS): { startTime: string; endTime: string } {
	const span = Number.isFinite(days) && days > 0 ? Math.floor(days) : DEFAULT_WINDOW_DAYS;
	const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (span - 1));
	return { startTime: formatLocalDate(start), endTime: formatLocalDate(now) };
}

/** sentences[] → 按 orderNo 排序的段落 + 发言人行文本 */
export function parseTranscriptData(data: unknown): {
	segments: TingjiTranscriptSegment[];
	text: string;
} {
	const record = asRecord(data);
	const sentences = Array.isArray(record.sentences) ? record.sentences : [];

	const segments: TingjiTranscriptSegment[] = [];
	for (const rawSentence of sentences) {
		const sentence = asRecord(rawSentence);
		const text = readString(sentence.context).trim();
		if (!text) continue;
		segments.push({
			speaker: readString(sentence.speakerName),
			speakerId: readString(sentence.speakerId) || undefined,
			text,
			startMs: readNumber(sentence.sentenceStartMs) ?? 0,
			endMs: readNumber(sentence.sentenceEndMs) ?? 0,
			orderNo: readNumber(sentence.orderNo) ?? 0,
		});
	}
	segments.sort((left, right) => left.orderNo - right.orderNo);

	const text = segments
		.map((segment) => (segment.speaker ? `${segment.speaker}：${segment.text}` : segment.text))
		.join("\n");

	return { segments, text };
}

/** 发言人 Markdown：`# 标题`，每段 `**发言人N**  mm:ss` + 空行 + 正文 */
export function renderTranscriptMarkdown(title: string, segments: TingjiTranscriptSegment[]): string {
	const header = title.trim() ? `# ${title.trim()}` : "# 听记转写稿";
	const blocks: string[] = [header];
	for (const segment of segments) {
		const content = segment.text.trim();
		if (!content) continue;
		const speaker = segment.speaker.trim() || "发言人";
		blocks.push(`**${speaker}**  ${formatTimestamp(segment.startMs)}`);
		blocks.push(content);
	}
	return `${blocks.join("\n\n")}\n`;
}

/** 毫秒 → mm:ss（超过 1 小时为 H:MM:SS） */
export function formatTimestamp(ms: number): string {
	const totalSeconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	const pad = (value: number): string => String(value).padStart(2, "0");
	if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
	return `${pad(minutes)}:${pad(seconds)}`;
}

// ─── 客户端 ───────────────────────────────────────────────

export class TingjiClient {
	private readonly settings: TingjiSettings;
	private readonly http: TingjiHttpAdapter;
	private readonly httpBinary: TingjiBinaryAdapter;

	constructor(deps: TingjiClientDeps) {
		this.settings = deps.settings;
		this.http = deps.http;
		this.httpBinary = deps.httpBinary;
	}

	/** POST /audio/my-list：默认 dataScope=mine、pageSize=20、最近 7 天（本地日期窗） */
	async list(query: ListQuery = {}): Promise<TingjiListResult> {
		const scope = query.scope ?? "mine";
		const hasExplicitWindow = Boolean(query.startTime || query.endTime);
		const window = hasExplicitWindow ? null : buildLocalDateWindow(new Date());
		const body: Record<string, unknown> = {
			dataScope: DATA_SCOPE_CODE[scope],
			pageNo: query.pageNo ?? 1,
			pageSize: query.pageSize ?? DEFAULT_PAGE_SIZE,
			startTime: query.startTime ?? window?.startTime,
			endTime: query.endTime ?? window?.endTime,
		};
		if (query.keyword) body.searchKeyword = query.keyword;

		const data = await this.request<Record<string, unknown>>("POST", LIST_PATH, { body });
		const rawRecords = Array.isArray(data.records) ? data.records : [];
		const records = rawRecords.map(toListItem);
		const total = readNumber(data.total) ?? records.length;
		return { records, total };
	}

	/** GET /audio/skill/info：详情（用于确认转写状态，返回体不含音频直链） */
	async detail(fileId: string): Promise<TingjiDetail> {
		assertFileId(fileId);
		const data = await this.request<Record<string, unknown>>("GET", DETAIL_PATH, {
			query: { fileId },
		});
		return toDetail(data, fileId);
	}

	/**
	 * POST /audio/transcription：发言人转写原文。
	 * 响应里带 audioProcessStatus 且非 2 时抛 TingjiError；raw 保留完整响应信封。
	 */
	async getTranscript(fileId: string): Promise<TingjiTranscriptResult> {
		assertFileId(fileId);
		const envelope = await this.requestEnvelope<Record<string, unknown>>("POST", TRANSCRIPTION_PATH, {
			body: { fileId },
		});
		const data = asRecord(envelope.data);
		const status = readNumber(data.audioProcessStatus);
		if (status !== undefined && status !== AudioProcessStatus.Success) {
			if (status === AudioProcessStatus.Failed) {
				throw new TingjiError("听记转写失败，无法拉取转写稿。", "TRANSCRIBE_FAILED");
			}
			throw new TingjiError("转写尚未完成，请稍后再试。", "TRANSCRIBE_PENDING");
		}

		const { segments, text } = parseTranscriptData(data);
		return { segments, text, raw: envelope };
	}

	/** GET /audio/download/audio：只拿预签名 URL + 文件名，不执行下载 */
	async getAudioDownloadInfo(fileId: string): Promise<AudioDownloadInfo> {
		assertFileId(fileId);
		const data = await this.request<Record<string, unknown>>("GET", DOWNLOAD_AUDIO_PATH, {
			query: { fileId },
		});
		const fileUrl = readString(data.fileUrl);
		if (!fileUrl) {
			throw new TingjiError("听记未返回音频下载地址。", "NO_FILE_URL");
		}
		return {
			fileUrl,
			fileName: readString(data.fileName) || `${fileId}.mp3`,
		};
	}

	/** 拉取预签名 URL 的二进制内容（音频）；失败信封（A0300 等）转成 TingjiError */
	async downloadAudioBinary(presignedUrl: string): Promise<ArrayBuffer> {
		if (!presignedUrl.trim()) {
			throw new TingjiError("音频下载地址为空。", "NO_FILE_URL");
		}

		let response: TingjiHttpBinaryResponse;
		try {
			response = await withTimeout(
				this.httpBinary({ url: presignedUrl, method: "GET", headers: {} }),
				this.requestTimeoutMs(),
				"下载音频",
			);
		} catch (error) {
			throw asTingjiError(error, "NETWORK", "下载音频请求失败");
		}

		if (response.buffer) return response.buffer;

		const json = asRecord(response.json);
		const code = readCode(json.code);
		const message = readString(json.msg) || readString(json.message) || "音频下载失败";
		if (code === "A0300") {
			throw new TingjiError("暂无下载权限（需 L2+）：音频下载被拒绝。", "A0300", response.status);
		}
		throw new TingjiError(
			`音频下载失败（HTTP ${response.status}${code ? `，code ${code}` : ""}）：${message}`,
			code || "DOWNLOAD_FAILED",
			response.status,
		);
	}

	/**
	 * 轮询 detail() 直到 audioProcessStatus=2。
	 * 3 抛 TRANSCRIBE_FAILED；超时抛 POLL_TIMEOUT；AbortSignal 取消抛 ABORTED。
	 */
	async pollUntilReady(
		fileId: string,
		onProgress?: (statusText: string) => void,
		signal?: AbortSignal,
	): Promise<TingjiDetail> {
		assertFileId(fileId);
		const interval = this.pollIntervalMs();
		const timeout = this.pollTimeoutMs();
		const deadline = Date.now() + timeout;

		for (;;) {
			throwIfAborted(signal);

			const detail = await this.detail(fileId);
			const statusText =
				detail.audioProcessStatusText ||
				AUDIO_PROCESS_STATUS_TEXT[detail.audioProcessStatus] ||
				"转写中";
			onProgress?.(statusText);

			if (detail.audioProcessStatus === AudioProcessStatus.Success) return detail;
			if (detail.audioProcessStatus === AudioProcessStatus.Failed) {
				throw new TingjiError("听记转写失败，请检查听记 App 内的录音。", "TRANSCRIBE_FAILED");
			}

			if (Date.now() >= deadline) {
				throw new TingjiError(
					`等待听记转写超时（已等待 ${Math.round(timeout / 1000)} 秒）。`,
					"POLL_TIMEOUT",
				);
			}

			await sleep(interval, signal);
		}
	}

	// ── 内部 ──────────────────────────────────────────────

	private async requestEnvelope<T>(
		method: "GET" | "POST",
		path: string,
		options: { query?: Record<string, string>; body?: Record<string, unknown> } = {},
	): Promise<{ code?: unknown; msg?: unknown; data: T }> {
		const token = this.settings.token?.trim();
		if (!token) {
			throw new TingjiError(
				"未配置东方听记 Token，请在插件设置页填写（听记 Web → 设置 → 连接 AI 工具）。",
				"NO_TOKEN",
			);
		}

		const query = options.query;
		const bodyStr = options.body === undefined ? undefined : JSON.stringify(options.body);
		const base = this.baseUrl();
		const queryString = query && Object.keys(query).length > 0 ? new URLSearchParams(query).toString() : "";
		const url = queryString ? `${base}${path}?${queryString}` : `${base}${path}`;

		const sign = buildGatewaySignHeaders({
			appId: CHANNEL_APP_ID,
			appSecret: CHANNEL_APP_SECRET,
			method,
			query,
			body: bodyStr,
		});
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
			Accept: "application/json",
			appId: sign.appId,
			nonce: sign.nonce,
			timestamp: sign.timestamp,
			sign: sign.sign,
		};
		if (bodyStr !== undefined) headers["Content-Type"] = "application/json";

		let response: TingjiHttpResponse;
		try {
			response = await withTimeout(
				this.http({ url, method, headers, body: bodyStr }),
				this.requestTimeoutMs(),
				`请求 ${path}`,
			);
		} catch (error) {
			throw asTingjiError(error, "NETWORK", `请求 ${path} 失败`);
		}

		const parsed = parseJson(response.text);
		if (response.status === 401) {
			throw new TingjiError(
				"东方听记 Token 无效或已过期，请在设置页重新填写。",
				"401",
				401,
			);
		}

		if (!parsed) {
			throw new TingjiError(
				`东方听记返回了非 JSON 内容（HTTP ${response.status}）：${truncate(response.text)}`,
				"BAD_RESPONSE",
				response.status,
			);
		}

		const code = readCode(parsed.code);
		if (code && code !== SUCCESS_CODE) {
			const msg = readString(parsed.msg) || readString(parsed.message) || "未返回错误描述";
			if (code === "A0300") {
				throw new TingjiError(`东方听记暂无权限：${msg}`, "A0300", response.status);
			}
			throw new TingjiError(`东方听记请求失败（code ${code}）：${msg}`, code, response.status);
		}

		if (response.status < 200 || response.status >= 300) {
			throw new TingjiError(
				`东方听记请求失败（HTTP ${response.status}）：${truncate(response.text)}`,
				`HTTP_${response.status}`,
				response.status,
			);
		}

		return { code: parsed.code, msg: parsed.msg, data: parsed.data as T };
	}

	private async request<T>(
		method: "GET" | "POST",
		path: string,
		options: { query?: Record<string, string>; body?: Record<string, unknown> } = {},
	): Promise<Record<string, unknown>> {
		const envelope = await this.requestEnvelope<unknown>(method, path, options);
		return asRecord(envelope.data);
	}

	private baseUrl(): string {
		const raw = this.settings.gatewayBaseUrl?.trim() || DEFAULT_TINGJI_SETTINGS.gatewayBaseUrl;
		return raw.replace(/\/+$/, "");
	}

	private requestTimeoutMs(): number {
		const value = this.settings.requestTimeoutMs;
		return Number.isFinite(value) && value > 0 ? value : DEFAULT_TINGJI_SETTINGS.requestTimeoutMs;
	}

	private pollIntervalMs(): number {
		const value = this.settings.pollIntervalMs;
		return Number.isFinite(value) && value > 0 ? value : DEFAULT_TINGJI_SETTINGS.pollIntervalMs;
	}

	private pollTimeoutMs(): number {
		const value = this.settings.pollTimeoutMs;
		return Number.isFinite(value) && value > 0 ? value : DEFAULT_TINGJI_SETTINGS.pollTimeoutMs;
	}
}

// ─── 映射与工具 ────────────────────────────────────────────

function toListItem(value: unknown): TingjiListItem {
	const record = asRecord(value);
	const status = readNumber(record.audioProcessStatus) ?? 0;
	return {
		fileId: readString(record.fileId),
		title: readString(record.title),
		aiAudioTitle: readString(record.aiAudioTitle),
		createTime: readString(record.createTime),
		duration: readNumber(record.duration) ?? 0,
		durationText: readString(record.durationText),
		fileSizeText: readString(record.fileSizeText),
		employeeName: readString(record.employeeName),
		audioProcessStatus: status,
		audioProcessStatusText:
			readString(record.audioProcessStatusText) || AUDIO_PROCESS_STATUS_TEXT[status] || "",
		myPermission: readNumber(record.myPermission) ?? 0,
		sourceChannelText: readString(record.sourceChannelText),
	};
}

function toDetail(value: unknown, fileId: string): TingjiDetail {
	const record = asRecord(value);
	const status = readNumber(record.audioProcessStatus) ?? 0;
	const keywords = Array.isArray(record.aiKeyword)
		? record.aiKeyword.map((keyword) => readString(keyword)).filter(Boolean)
		: [];
	return {
		fileId: readString(record.fileId) || fileId,
		title: readString(record.title),
		aiAudioTitle: readString(record.aiAudioTitle),
		createTime: readString(record.createTime),
		duration: readNumber(record.duration) ?? 0,
		durationText: readString(record.durationText),
		fileSizeText: readString(record.fileSizeText),
		employeeName: readString(record.employeeName),
		audioProcessStatus: status,
		audioProcessStatusText:
			readString(record.audioProcessStatusText) || AUDIO_PROCESS_STATUS_TEXT[status] || "",
		myPermission: readNumber(record.myPermission) ?? 0,
		aiKeyword: keywords,
	};
}

function assertFileId(fileId: string): void {
	if (!fileId?.trim()) {
		throw new TingjiError("缺少听记 fileId。", "NO_FILE_ID");
	}
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, step: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new TingjiError(`${step}超时（${Math.round(timeoutMs / 1000)} 秒）。`, "TIMEOUT"));
		}, timeoutMs);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		throwIfAborted(signal);
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new TingjiError("听记转写轮询已取消。", "ABORTED"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new TingjiError("听记转写轮询已取消。", "ABORTED");
	}
}

function asTingjiError(error: unknown, code: string, prefix: string): TingjiError {
	if (error instanceof TingjiError) return error;
	const message = error instanceof Error ? error.message : String(error);
	return new TingjiError(`${prefix}：${message}`, code);
}

function parseJson(text: string): Record<string, unknown> | null {
	if (!text?.trim()) return null;
	try {
		const parsed: unknown = JSON.parse(text);
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function truncate(text: string): string {
	const limit = 500;
	return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function readString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function readCode(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number") return String(value);
	return "";
}

function readNumber(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isNaN(value) ? undefined : value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isNaN(parsed) ? undefined : parsed;
	}
	return undefined;
}
