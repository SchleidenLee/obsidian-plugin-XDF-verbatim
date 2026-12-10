// 运行：node --test tests/session-guard.test.ts
// BUG-1 / BUG-2 的纯判定：听记导入忙碌守卫、重绑时保护 tingji 会话。
import test from "node:test";
import assert from "node:assert/strict";
import { isImportBusy, isPathInFolder, isTingjiSessionInFolder } from "../src/util/session-guard.ts";

const DIR = "Admin/周例会/FY27/2026秋季/2026-12-11 第1次例会/attachment";

// ── BUG-1：忙碌态拒绝导入 ──────────────────────────────────

test("录音中（含暂停）一律拒绝导入", () => {
	for (const state of [null, "idle", "recorded", "transcribed"] as const) {
		assert.equal(isImportBusy(state, true), true);
	}
});

test("上传 / 转写 / 整理 / 写入进行中拒绝导入", () => {
	assert.equal(isImportBusy("uploading", false), true);
	assert.equal(isImportBusy("transcribing", false), true);
	assert.equal(isImportBusy("organizing", false), true);
	assert.equal(isImportBusy("writing", false), true);
});

test("空闲 / 已录音 / 已转写 / 出错且未录音时允许导入", () => {
	for (const state of [null, undefined, "idle", "recorded", "transcribed", "organized", "done", "error"] as const) {
		assert.equal(isImportBusy(state, false), false);
	}
});

// ── BUG-2：重绑不得覆盖 tingji 会话 ────────────────────────

test("tingji 会话（mp3）在同目录时受保护", () => {
	const session = {
		source: "tingji" as const,
		tingjiFileId: "7cf16486ca4e465e85e32e12a8fbcb09",
		audioPath: `${DIR}/音频-测试会议-20261211.mp3`,
	};
	assert.equal(isTingjiSessionInFolder(session, DIR), true);
});

test("旧数据缺 source 但带 tingjiFileId 时同样受保护", () => {
	const session = {
		source: "local" as const,
		tingjiFileId: "F1",
		audioPath: `${DIR}/音频-测试会议-20261211.mp3`,
	};
	assert.equal(isTingjiSessionInFolder(session, DIR), true);
});

test("本地 webm 会话不进入 tingji 保护分支（保持讯飞旧行为）", () => {
	const session = {
		source: "local" as const,
		tingjiFileId: null,
		audioPath: `${DIR}/2026-12-11 会议记录.webm`,
	};
	assert.equal(isTingjiSessionInFolder(session, DIR), false);
});

test("tingji 会话在别的例会目录时不保护（允许按新目录重建）", () => {
	const session = {
		source: "tingji" as const,
		tingjiFileId: "F1",
		audioPath: `${DIR.replace("2026-12-11 第1次例会", "2026-12-18 第2次例会")}/音频-测试.mp3`,
	};
	assert.equal(isTingjiSessionInFolder(session, DIR), false);
});

test("前缀相近的兄弟目录不算同目录", () => {
	assert.equal(isPathInFolder(`${DIR}2/音频.mp3`, DIR), false);
	assert.equal(isPathInFolder(`${DIR}/音频.mp3`, `${DIR}/`), true);
});

test("无会话时不保护", () => {
	assert.equal(isTingjiSessionInFolder(null, DIR), false);
	assert.equal(isTingjiSessionInFolder(undefined, DIR), false);
});
