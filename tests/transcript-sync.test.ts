// 运行：node --test tests/transcript-sync.test.ts
// 纯逻辑，不依赖 Obsidian 运行时。
import test from "node:test";
import assert from "node:assert/strict";
import {
	planTranscriptSync,
	SESSION_TRANSCRIPT_WRITE_POLICY,
	shouldSyncTranscriptOnSave,
} from "../src/util/transcript-sync.ts";

const DIR = "Admin/周例会/FY27/2026秋季/2026-10-29 第3次例会/attachment";

test("讯飞转写完成落盘：同目录统一命名逐字稿 md", () => {
	assert.deepEqual(planTranscriptSync(`${DIR}/2026-12-11 教研笔记.webm`, "第一段\n第二段  "), {
		path: `${DIR}/2026-12-11 教研笔记 逐字稿.md`,
		content: "第一段\n第二段\n",
	});
});

test("编辑后防抖保存：同一音频始终覆盖同一文件（路径不变，内容更新）", () => {
	const first = planTranscriptSync(`${DIR}/2026-12-11 教研笔记.webm`, "旧内容");
	const second = planTranscriptSync(`${DIR}/2026-12-11 教研笔记.webm`, "编辑后的内容");
	assert.ok(first && second);
	assert.equal(first.path, second.path);
	assert.equal(second.content, "编辑后的内容\n");
});

test("空转写稿与无效音频路径不产生落盘计划", () => {
	assert.equal(planTranscriptSync(`${DIR}/2026-12-11 教研笔记.webm`, "   \n"), null);
	assert.equal(planTranscriptSync("", "正文"), null);
});

test("来源策略：讯飞保存时同步，听记导入时已渲染不再覆盖", () => {
	assert.equal(shouldSyncTranscriptOnSave("local"), true);
	assert.equal(shouldSyncTranscriptOnSave("tingji"), false);
	assert.equal(SESSION_TRANSCRIPT_WRITE_POLICY.local.syncOnSave, true);
	assert.equal(SESSION_TRANSCRIPT_WRITE_POLICY.tingji.syncOnSave, false);
});
