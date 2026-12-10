// 运行：node --test tests/tingji-client.test.ts
// 用假适配器验证请求形态、错误映射、状态轮询与转写稿解析；不访问真实网络。
import test from "node:test";
import assert from "node:assert/strict";
import {
	TingjiClient,
	buildLocalDateWindow,
	formatLocalDate,
	parseTranscriptData,
	renderTranscriptMarkdown,
} from "../src/tingji/client.ts";
import type {
	TingjiHttpBinaryResponse,
	TingjiHttpRequest,
	TingjiHttpResponse,
} from "../src/tingji/client.ts";
import { DEFAULT_TINGJI_SETTINGS, TingjiError } from "../src/tingji/types.ts";

type Responder = (req: TingjiHttpRequest, index: number) => TingjiHttpResponse;

function createClient(
	responder: Responder,
	options: {
		token?: string;
		binary?: () => Promise<TingjiHttpBinaryResponse>;
	} = {},
): { client: TingjiClient; calls: TingjiHttpRequest[] } {
	const calls: TingjiHttpRequest[] = [];
	const client = new TingjiClient({
		settings: {
			...DEFAULT_TINGJI_SETTINGS,
			token: options.token ?? "test-token",
			requestTimeoutMs: 1_000,
			pollIntervalMs: 1,
			pollTimeoutMs: 1_000,
		},
		http: async (req) => {
			calls.push(req);
			return responder(req, calls.length);
		},
		httpBinary:
			options.binary ??
			(async () => ({
				status: 200,
				contentType: "audio/mpeg",
				buffer: new Uint8Array([1, 2, 3]).buffer,
			})),
	});
	return { client, calls };
}

function envelope(data: unknown, code = "1"): string {
	return JSON.stringify({ code, msg: code === "1" ? "success" : "failed", data });
}

const SENTENCES = [
	{
		sentenceId: "s2",
		speakerId: "2",
		speakerName: "发言人2",
		context: "第二句",
		orderNo: 2,
		sentenceStartMs: 12_000,
		sentenceEndMs: 15_000,
		duration: 3_000,
	},
	{
		sentenceId: "s1",
		speakerId: "1",
		speakerName: "发言人1",
		context: "第一句",
		orderNo: 1,
		sentenceStartMs: 5_000,
		sentenceEndMs: 8_000,
		duration: 3_000,
	},
];

// ── 本地日期窗 ─────────────────────────────────────────────

test("formatLocalDate 用本地日期：北京时间清晨不落到前一天（UTC 坑）", () => {
	const morning = new Date(2026, 11, 11, 7, 30);
	assert.equal(formatLocalDate(morning), "2026-12-11");
});

test("buildLocalDateWindow 默认近 7 天（含当天）", () => {
	const now = new Date(2026, 11, 11, 9, 0);
	assert.deepEqual(buildLocalDateWindow(now), {
		startTime: "2026-12-05",
		endTime: "2026-12-11",
	});
});

// ── 列表 ──────────────────────────────────────────────────

test("list 请求：POST /audio/my-list，dataScope=mine，默认 7 天本地日期窗", async () => {
	const { client, calls } = createClient(() => ({
		status: 200,
		text: envelope({
			records: [
				{
					fileId: "F1",
					title: "测试会议",
					aiAudioTitle: "AI 概括",
					createTime: "2026-12-11 09:00",
					duration: 125,
					durationText: "02:05",
					fileSizeText: "0.36M",
					employeeName: "张三",
					audioProcessStatus: 2,
					audioProcessStatusText: "转写成功",
					myPermission: 5,
					sourceChannelText: "东方听记PC端",
				},
			],
			total: 1,
		}),
	}));

	const result = await client.list();
	assert.equal(result.total, 1);
	const item = result.records[0];
	assert.equal(item.fileId, "F1");
	assert.equal(item.title, "测试会议");
	assert.equal(item.audioProcessStatus, 2);
	assert.equal(item.audioProcessStatusText, "转写成功");
	assert.equal(item.myPermission, 5);

	assert.equal(calls.length, 1);
	const req = calls[0];
	assert.equal(req.method, "POST");
	assert.ok(req.url.startsWith(`${DEFAULT_TINGJI_SETTINGS.gatewayBaseUrl}/audio/my-list`));
	assert.equal(req.headers.Authorization, "Bearer test-token");
	assert.equal(req.headers.appId, "note_tingji");
	assert.equal(req.headers["Content-Type"], "application/json");
	assert.ok(req.headers.sign.length > 0);

	const body = JSON.parse(req.body ?? "{}") as Record<string, unknown>;
	assert.equal(body.dataScope, 1);
	assert.equal(body.pageNo, 1);
	assert.equal(body.pageSize, 20);
	assert.equal(body.startTime, buildLocalDateWindow(new Date()).startTime);
	assert.equal(body.endTime, formatLocalDate(new Date()));
});

test("list 传入显式日期窗时不覆盖", async () => {
	const { client, calls } = createClient(() => ({
		status: 200,
		text: envelope({ records: [], total: 0 }),
	}));
	await client.list({ scope: "accessible", startTime: "2026-01-01", endTime: "2026-01-31" });
	const body = JSON.parse(calls[0].body ?? "{}") as Record<string, unknown>;
	assert.equal(body.dataScope, 0);
	assert.equal(body.startTime, "2026-01-01");
	assert.equal(body.endTime, "2026-01-31");
});

// ── 错误映射 ───────────────────────────────────────────────

test("HTTP 401 → TingjiError.isAuthError()", async () => {
	const { client } = createClient(() => ({ status: 401, text: "" }));
	await assert.rejects(client.list(), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.isAuthError(), true);
		return true;
	});
});

test("业务 code=A0300 → isPermissionError()", async () => {
	const { client } = createClient(() => ({
		status: 200,
		text: JSON.stringify({ code: "A0300", msg: "暂无权限" }),
	}));
	await assert.rejects(client.list(), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.isPermissionError(), true);
		return true;
	});
});

test("非 JSON 响应给出 BAD_RESPONSE", async () => {
	const { client } = createClient(() => ({ status: 200, text: "<html>oops</html>" }));
	await assert.rejects(client.list(), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.code, "BAD_RESPONSE");
		return true;
	});
});

test("未填写 Token 时不发请求", async () => {
	const { client, calls } = createClient(() => ({ status: 200, text: envelope({}) }), { token: "" });
	await assert.rejects(client.list(), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.code, "NO_TOKEN");
		return true;
	});
	assert.equal(calls.length, 0);
});

// ── 详情 / 转写 ─────────────────────────────────────────────

test("detail 请求 GET /audio/skill/info?fileId=", async () => {
	const { client, calls } = createClient(() => ({
		status: 200,
		text: envelope({ fileId: "F1", title: "测试会议", audioProcessStatus: 2, aiKeyword: ["a", "b"] }),
	}));
	const detail = await client.detail("F1");
	assert.equal(calls[0].method, "GET");
	assert.ok(calls[0].url.endsWith("/audio/skill/info?fileId=F1"));
	assert.equal(detail.title, "测试会议");
	assert.deepEqual(detail.aiKeyword, ["a", "b"]);
});

test("getTranscript：状态非 2 抛「转写尚未完成」", async () => {
	const { client } = createClient(() => ({
		status: 200,
		text: envelope({ audioProcessStatus: 1, sentences: [] }),
	}));
	await assert.rejects(client.getTranscript("F1"), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.code, "TRANSCRIBE_PENDING");
		assert.match(error.message, /转写尚未完成/);
		return true;
	});
});

test("getTranscript：sentences 按 orderNo 排序，raw 保留完整响应", async () => {
	const payload = envelope({ audioProcessStatus: 2, sentences: SENTENCES, transcriptionUrl: "https://x" });
	const { client, calls } = createClient(() => ({ status: 200, text: payload }));
	const result = await client.getTranscript("F1");

	assert.deepEqual(
		result.segments.map((segment) => segment.text),
		["第一句", "第二句"],
	);
	assert.equal(result.text, "发言人1：第一句\n发言人2：第二句");
	assert.deepEqual(result.raw, JSON.parse(payload));
	assert.equal(calls[0].method, "POST");
	assert.ok(calls[0].url.endsWith("/audio/transcription"));
	assert.deepEqual(JSON.parse(calls[0].body ?? "{}"), { fileId: "F1" });
});

test("parseTranscriptData 忽略空正文，缺字段不炸", () => {
	const parsed = parseTranscriptData({
		sentences: [
			{ speakerName: "发言人1", context: "  ", orderNo: 1 },
			{ context: "无发言人", orderNo: 2 },
		],
	});
	assert.equal(parsed.segments.length, 1);
	assert.equal(parsed.segments[0].speaker, "");
	assert.equal(parsed.segments[0].text, "无发言人");
	assert.equal(parsed.text, "无发言人");
});

test("renderTranscriptMarkdown：标题 + 发言人 mm:ss + 空行 + 正文", () => {
	const { segments } = parseTranscriptData({ sentences: SENTENCES });
	const markdown = renderTranscriptMarkdown("测试会议", segments);
	assert.equal(
		markdown,
		"# 测试会议\n\n**发言人1**  00:05\n\n第一句\n\n**发言人2**  00:12\n\n第二句\n",
	);
});

// ── 音频下载 ───────────────────────────────────────────────

test("getAudioDownloadInfo：GET /audio/download/audio 返回预签名 URL 与文件名", async () => {
	const { client, calls } = createClient(() => ({
		status: 200,
		text: envelope({
			fileUrl: "https://cdn.example.com/a.mp3",
			fileName: "音频-测试会议-20261211.mp3",
		}),
	}));
	const info = await client.getAudioDownloadInfo("F1");
	assert.equal(calls[0].method, "GET");
	assert.ok(calls[0].url.endsWith("/audio/download/audio?fileId=F1"));
	assert.deepEqual(info, {
		fileUrl: "https://cdn.example.com/a.mp3",
		fileName: "音频-测试会议-20261211.mp3",
	});
});

test("downloadAudioBinary：返回二进制", async () => {
	const { client } = createClient(() => ({ status: 200, text: envelope({}) }));
	const buffer = await client.downloadAudioBinary("https://cdn.example.com/a.mp3");
	assert.equal(buffer.byteLength, 3);
});

test("downloadAudioBinary：JSON 信封 A0300 → 无权限错误", async () => {
	const { client } = createClient(() => ({ status: 200, text: envelope({}) }), {
		binary: async () => ({
			status: 200,
			contentType: "application/json",
			buffer: null,
			json: { code: "A0300", msg: "暂无权限" },
		}),
	});
	await assert.rejects(client.downloadAudioBinary("https://cdn.example.com/a.mp3"), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.isPermissionError(), true);
		return true;
	});
});

// ── 轮询 ──────────────────────────────────────────────────

test("pollUntilReady：1（转写中）→ 2（成功），回传进度", async () => {
	const statuses = [1, 2];
	const { client, calls } = createClient((req, index) => {
		const status = statuses[Math.min(index - 1, statuses.length - 1)];
		return {
			status: 200,
			text: envelope({
				fileId: "F1",
				title: "测试会议",
				audioProcessStatus: status,
				audioProcessStatusText: status === 1 ? "转写中" : "转写成功",
			}),
		};
	});

	const progress: string[] = [];
	const detail = await client.pollUntilReady("F1", (label) => progress.push(label));

	assert.equal(detail.audioProcessStatus, 2);
	assert.deepEqual(progress, ["转写中", "转写成功"]);
	assert.equal(calls.length, 2);
});

test("pollUntilReady：3（失败）抛 TRANSCRIBE_FAILED", async () => {
	const { client } = createClient(() => ({
		status: 200,
		text: envelope({ audioProcessStatus: 3, audioProcessStatusText: "转写失败" }),
	}));
	await assert.rejects(client.pollUntilReady("F1"), (error: unknown) => {
		assert.ok(error instanceof TingjiError);
		assert.equal(error.code, "TRANSCRIBE_FAILED");
		return true;
	});
});

test("pollUntilReady：AbortSignal 取消抛 ABORTED", async () => {
	const controller = new AbortController();
	controller.abort();
	const { client } = createClient(() => ({
		status: 200,
		text: envelope({ audioProcessStatus: 1 }),
	}));
	await assert.rejects(
		client.pollUntilReady("F1", undefined, controller.signal),
		(error: unknown) => {
			assert.ok(error instanceof TingjiError);
			assert.equal(error.code, "ABORTED");
			return true;
		},
	);
});
