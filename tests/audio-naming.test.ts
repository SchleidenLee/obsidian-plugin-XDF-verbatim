// 运行：node --test tests/audio-naming.test.ts
// Node >= 22.18 默认支持 TS 类型剥离；不依赖 Obsidian 运行时，无需安装额外依赖。
import test from "node:test";
import assert from "node:assert/strict";
import {
	buildSessionFileNamePlan,
	buildTranscriptBaseName,
	buildTranscriptBaseNameForAudio,
	buildTranscriptPathForAudio,
	findLatestSessionFilePair,
	isOwnedAudioBasename,
	isOwnedAudioPath,
	isOwnedMp3Path,
	matchTranscriptBasename,
} from "../src/util/audio-naming.ts";

const DIR = "Admin/周例会/FY27/2026秋季/2026-10-29 第3次例会/attachment";
const NAME = "会议记录";

test("基础名匹配", () => {
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录", NAME), true);
});

test("BUG-1 回归：空格数字重名必须匹配", () => {
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录 1", NAME), true);
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录 12", NAME), true);
});

test("兼容历史括号形式，但不接受混合形式", () => {
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录 (1)", NAME), true);
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录 (2)", NAME), true);
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录 1 (1)", NAME), false);
});

test("不误匹配其他类型或前后缀", () => {
	assert.equal(isOwnedAudioBasename("2026-11-05 教研笔记", NAME), false);
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录x", NAME), false);
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录 1x", NAME), false);
});

test("displayName 含正则特殊字符时安全", () => {
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录(草) 1", "会议记录(草)"), true);
	assert.equal(isOwnedAudioBasename("2026-11-05 会议记录X 1", "会议记录(草)"), false);
});

test("路径保护：同目录同类型（含空格数字/历史括号）返回 true", () => {
	assert.equal(isOwnedAudioPath(`${DIR}/2026-11-05 会议记录.webm`, DIR, NAME), true);
	assert.equal(isOwnedAudioPath(`${DIR}/2026-11-05 会议记录 1.webm`, DIR, NAME), true);
	assert.equal(isOwnedAudioPath(`${DIR}/2026-11-05 会议记录 (3).webm`, DIR, NAME), true);
});

test("路径保护：其他类型、其他目录、子目录、非 webm 均不保护", () => {
	assert.equal(isOwnedAudioPath(`${DIR}/2026-11-05 教研笔记 2.webm`, DIR, NAME), false);
	assert.equal(isOwnedAudioPath(`Other/2026-11-05 会议记录 1.webm`, DIR, NAME), false);
	// 相近前缀目录不算同一 attachment
	assert.equal(isOwnedAudioPath(`${DIR}2/2026-11-05 会议记录 1.webm`, DIR, NAME), false);
	assert.equal(isOwnedAudioPath(`${DIR}/sub/2026-11-05 会议记录 1.webm`, DIR, NAME), false);
	assert.equal(isOwnedAudioPath(`${DIR}/2026-11-05 会议记录 1.md`, DIR, NAME), false);
});

test("命名计划按来源参数化：webm 无逐字稿，听记带逐字稿与后缀", () => {
	const date = new Date(2026, 11, 11, 23, 30);
	assert.deepEqual(buildSessionFileNamePlan(date, "教研笔记", "tingji"), {
		audioBaseName: "2026-12-11 教研笔记",
		audioExtension: "mp3",
		transcriptBaseName: "2026-12-11 教研笔记 逐字稿",
	});
	assert.deepEqual(buildSessionFileNamePlan(date, "教研笔记", "tingji", ".WAV"), {
		audioBaseName: "2026-12-11 教研笔记",
		audioExtension: "wav",
		transcriptBaseName: "2026-12-11 教研笔记 逐字稿",
	});
	assert.deepEqual(buildSessionFileNamePlan(date, "教研笔记", "webm"), {
		audioBaseName: "2026-12-11 教研笔记",
		audioExtension: "webm",
		transcriptBaseName: null,
	});
	assert.equal(buildTranscriptBaseName("2026-12-11 教研笔记 1"), "2026-12-11 教研笔记 1 逐字稿");
});

test("从音频路径生成同目录逐字稿名（两源共用，不散落主流程）", () => {
	assert.equal(
		buildTranscriptBaseNameForAudio(`${DIR}/2026-12-11 教研笔记.mp3`),
		"2026-12-11 教研笔记 逐字稿",
	);
	assert.equal(
		buildTranscriptPathForAudio(`${DIR}/2026-12-11 教研笔记 1.webm`),
		`${DIR}/2026-12-11 教研笔记 1 逐字稿.md`,
	);
	assert.equal(
		buildTranscriptPathForAudio("2026-12-11 教研笔记.mp3"),
		"2026-12-11 教研笔记 逐字稿.md",
	);
	assert.equal(buildTranscriptBaseNameForAudio(`${DIR}/`), null);
	assert.equal(buildTranscriptPathForAudio(""), null);
});

test("mp3 识别与 webm 语义隔离", () => {
	assert.equal(isOwnedMp3Path(`${DIR}/2026-11-05 会议记录.mp3`, DIR, NAME), true);
	assert.equal(isOwnedMp3Path(`${DIR}/2026-11-05 会议记录 2.mp3`, DIR, NAME), true);
	assert.equal(isOwnedMp3Path(`${DIR}/2026-11-05 会议记录.webm`, DIR, NAME), false);
	assert.equal(isOwnedMp3Path(`${DIR}/2026-11-05 会议记录 1.md`, DIR, NAME), false);
	assert.equal(isOwnedMp3Path(`${DIR}/2026-11-05 教研笔记.mp3`, DIR, NAME), false);
	assert.equal(isOwnedMp3Path(`Other/2026-11-05 会议记录.mp3`, DIR, NAME), false);
	assert.equal(isOwnedMp3Path(`${DIR}/sub/2026-11-05 会议记录.mp3`, DIR, NAME), false);
});

test("逐字稿名匹配并回推音频基础名", () => {
	assert.equal(matchTranscriptBasename("2026-12-11 教研笔记 逐字稿", "教研笔记"), "2026-12-11 教研笔记");
	assert.equal(matchTranscriptBasename("2026-12-11 教研笔记 1 逐字稿", "教研笔记"), "2026-12-11 教研笔记 1");
	// uniquePath 对 md 再重名时序号落在「逐字稿」之后，仍能回推同前缀音频
	assert.equal(matchTranscriptBasename("2026-12-11 教研笔记 逐字稿 1", "教研笔记"), "2026-12-11 教研笔记");
	assert.equal(matchTranscriptBasename("7cf16486ca4e465e85e32e12a8fbcb09-transcript", "教研笔记"), null);
	assert.equal(matchTranscriptBasename("2026-12-11 教研笔记2 逐字稿", "教研笔记"), null);
});

test("两源统一找回：mp3+逐字稿对取最新，忽略 json/旧 hash 名与相近前缀", () => {
	const files = [
		{ basename: "2026-12-10 教研笔记", extension: "mp3", mtime: 100 },
		{ basename: "2026-12-10 教研笔记 逐字稿", extension: "md", mtime: 110 },
		{ basename: "2026-12-11 教研笔记", extension: "mp3", mtime: 200 },
		{ basename: "2026-12-11 教研笔记 逐字稿", extension: "md", mtime: 210 },
		{ basename: "2026-12-11 教研笔记 1", extension: "mp3", mtime: 300 },
		{ basename: "2026-12-11 教研笔记 1 逐字稿", extension: "md", mtime: 310 },
		{ basename: "2026-12-11 教研笔记 逐字稿", extension: "json", mtime: 900 },
		{ basename: "7cf16486ca4e465e85e32e12a8fbcb09-transcript", extension: "md", mtime: 950 },
		// 旧听记原名/哈希名音频：不按新命名认领，也不报错
		{ basename: "7cf16486ca4e465e85e32e12a8fbcb09", extension: "mp3", mtime: 960 },
		{ basename: "2026-12-11 教研笔记2", extension: "mp3", mtime: 980 },
		{ basename: "2026-12-11 会议记录", extension: "mp3", mtime: 990 },
	];

	assert.deepEqual(findLatestSessionFilePair(DIR, files, "教研笔记"), {
		source: "tingji",
		audioPath: `${DIR}/2026-12-11 教研笔记 1.mp3`,
		transcriptPath: `${DIR}/2026-12-11 教研笔记 1 逐字稿.md`,
		hasAudio: true,
		mtime: 300,
	});
});

test("两源统一找回：webm+逐字稿对同样回稿", () => {
	const files = [
		{ basename: "2026-12-11 教研笔记", extension: "webm", mtime: 100 },
		{ basename: "2026-12-11 教研笔记 逐字稿", extension: "md", mtime: 150 },
	];
	assert.deepEqual(findLatestSessionFilePair(DIR, files, "教研笔记"), {
		source: "local",
		audioPath: `${DIR}/2026-12-11 教研笔记.webm`,
		transcriptPath: `${DIR}/2026-12-11 教研笔记 逐字稿.md`,
		hasAudio: true,
		mtime: 100,
	});
});

test("两源统一找回：webm 无逐字稿降级为仅音频（旧数据兼容）", () => {
	const files = [
		{ basename: "2026-12-11 教研笔记", extension: "webm", mtime: 200 },
		{ basename: "2026-12-11 教研笔记 逐字稿", extension: "json", mtime: 300 },
	];
	assert.deepEqual(findLatestSessionFilePair(DIR, files, "教研笔记"), {
		source: "local",
		audioPath: `${DIR}/2026-12-11 教研笔记.webm`,
		transcriptPath: null,
		hasAudio: true,
		mtime: 200,
	});
});

test("音频缺失时允许仅凭逐字稿回稿（听记 mp3 被删）", () => {
	const files = [{ basename: "2026-12-11 教研笔记 逐字稿", extension: "md", mtime: 500 }];
	assert.equal(findLatestSessionFilePair(DIR, files, "教研笔记"), null);
	assert.deepEqual(
		findLatestSessionFilePair(DIR, files, "教研笔记", undefined, { allowTranscriptOnly: true }),
		{
			source: "tingji",
			audioPath: `${DIR}/2026-12-11 教研笔记.mp3`,
			transcriptPath: `${DIR}/2026-12-11 教研笔记 逐字稿.md`,
			hasAudio: false,
			mtime: 500,
		},
	);
});

test("两源统一找回：按可接受音频后缀集合过滤", () => {
	const files = [
		{ basename: "2026-12-11 教研笔记", extension: "webm", mtime: 100 },
		{ basename: "2026-12-11 教研笔记 1", extension: "mp3", mtime: 900 },
	];
	assert.deepEqual(
		findLatestSessionFilePair(DIR, files, "教研笔记", [{ extension: "webm", source: "local" }]),
		{
			source: "local",
			audioPath: `${DIR}/2026-12-11 教研笔记.webm`,
			transcriptPath: null,
			hasAudio: true,
			mtime: 100,
		},
	);
	assert.equal(findLatestSessionFilePair(DIR, [], "教研笔记"), null);
});
